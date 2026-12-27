//! High-precision Rust WASM spatial raycaster:
//! - Broadphase: SoA world bounding-sphere pruning (`O(1)` per entity, ray-inside-sphere safe)
//! - Narrowphase: Compact flat Linear SAH-BVH2 + Möller–Trumbore triangle intersection
//!   in entity local space (supporting arbitrary rotation, non-uniform & negative scale),
//!   falling back cleanly to bounding-sphere picking when an entity has no registered mesh BVH.

use crate::handle::EntityId;
use crate::math::{Mat4, Ray, Vec3};
use crate::world::{World, FLAG_ALIVE, FLAG_VISIBLE, MESH_NONE};

const BVH_LEAF_MAX: usize = 4;
const BVH_MAX_DEPTH: usize = 24;

#[derive(Copy, Clone, Debug)]
pub struct BvhNode {
    pub min: [f32; 3],
    pub max: [f32; 3],
    /// When `tri_count > 0`, start index into `MeshBvh::tris`; otherwise right child node index (`left = idx + 1`).
    pub left_or_first: u32,
    pub tri_count: u32,
}

#[derive(Copy, Clone, Debug)]
struct BvhTri {
    v0: [f32; 3],
    e1: [f32; 3],
    e2: [f32; 3],
    orig_index: u32,
}

#[derive(Clone, Debug)]
pub struct MeshBvh {
    nodes: Vec<BvhNode>,
    tris: Vec<BvhTri>,
}

#[derive(Copy, Clone, Debug)]
struct Aabb3 {
    min: [f32; 3],
    max: [f32; 3],
}

impl Aabb3 {
    #[inline]
    fn empty() -> Self {
        Self {
            min: [f32::INFINITY; 3],
            max: [f32::NEG_INFINITY; 3],
        }
    }

    #[inline]
    fn expand_point(&mut self, p: [f32; 3]) {
        for a in 0..3 {
            if p[a] < self.min[a] { self.min[a] = p[a]; }
            if p[a] > self.max[a] { self.max[a] = p[a]; }
        }
    }

    #[inline]
    fn expand_aabb(&mut self, other: Aabb3) {
        for a in 0..3 {
            if other.min[a] < self.min[a] { self.min[a] = other.min[a]; }
            if other.max[a] > self.max[a] { self.max[a] = other.max[a]; }
        }
    }
}

#[inline]
fn intersect_aabb(
    orig: [f32; 3],
    inv_dir: [f32; 3],
    bmin: [f32; 3],
    bmax: [f32; 3],
    max_t: f32,
) -> f32 {
    let mut tmin = 0.0f32;
    let mut tmax = max_t;
    for a in 0..3 {
        let t0 = (bmin[a] - orig[a]) * inv_dir[a];
        let t1 = (bmax[a] - orig[a]) * inv_dir[a];
        let lo = t0.min(t1);
        let hi = t0.max(t1);
        if lo > tmin { tmin = lo; }
        if hi < tmax { tmax = hi; }
    }
    if tmax >= tmin { tmin } else { f32::INFINITY }
}

struct BuildTri {
    tri: BvhTri,
    bounds: Aabb3,
    centroid: [f32; 3],
}

impl MeshBvh {
    /// Builds a compact flat Linear SAH-BVH2 from interleaved vertex floats (`pos` at offset 0..3) and triangle indices.
    pub fn build(vertices: &[f32], stride_floats: usize, indices: &[u32]) -> Option<Self> {
        if stride_floats < 3 || vertices.len() < stride_floats || indices.len() < 3 {
            return None;
        }
        let vcount = vertices.len() / stride_floats;
        let tcount = indices.len() / 3;
        let mut items = Vec::with_capacity(tcount);

        for ti in 0..tcount {
            let i0 = indices[ti * 3] as usize;
            let i1 = indices[ti * 3 + 1] as usize;
            let i2 = indices[ti * 3 + 2] as usize;
            if i0 >= vcount || i1 >= vcount || i2 >= vcount {
                continue;
            }
            let o0 = i0 * stride_floats;
            let o1 = i1 * stride_floats;
            let o2 = i2 * stride_floats;
            let v0 = [vertices[o0], vertices[o0 + 1], vertices[o0 + 2]];
            let v1 = [vertices[o1], vertices[o1 + 1], vertices[o1 + 2]];
            let v2 = [vertices[o2], vertices[o2 + 1], vertices[o2 + 2]];
            if !(v0[0].is_finite() && v0[1].is_finite() && v0[2].is_finite()
                && v1[0].is_finite() && v1[1].is_finite() && v1[2].is_finite()
                && v2[0].is_finite() && v2[1].is_finite() && v2[2].is_finite())
            {
                continue;
            }
            let e1 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
            let e2 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
            let cx = e1[1] * e2[2] - e1[2] * e2[1];
            let cy = e1[2] * e2[0] - e1[0] * e2[2];
            let cz = e1[0] * e2[1] - e1[1] * e2[0];
            if cx * cx + cy * cy + cz * cz < 1e-18 {
                continue;
            }
            let mut bounds = Aabb3::empty();
            bounds.expand_point(v0);
            bounds.expand_point(v1);
            bounds.expand_point(v2);
            let centroid = [
                (v0[0] + v1[0] + v2[0]) * (1.0 / 3.0),
                (v0[1] + v1[1] + v2[1]) * (1.0 / 3.0),
                (v0[2] + v1[2] + v2[2]) * (1.0 / 3.0),
            ];
            items.push(BuildTri {
                tri: BvhTri { v0, e1, e2, orig_index: ti as u32 },
                bounds,
                centroid,
            });
        }

        if items.is_empty() {
            return None;
        }

        let mut nodes = Vec::with_capacity(items.len() * 2);
        let mut tris = Vec::with_capacity(items.len());
        Self::build_recursive(&mut items, 0, &mut nodes, &mut tris);
        Some(Self { nodes, tris })
    }

    fn build_recursive(
        items: &mut [BuildTri],
        depth: usize,
        nodes: &mut Vec<BvhNode>,
        tris: &mut Vec<BvhTri>,
    ) {
        let mut node_box = Aabb3::empty();
        let mut cent_box = Aabb3::empty();
        for it in items.iter() {
            node_box.expand_aabb(it.bounds);
            cent_box.expand_point(it.centroid);
        }

        let node_idx = nodes.len();
        nodes.push(BvhNode {
            min: node_box.min,
            max: node_box.max,
            left_or_first: 0,
            tri_count: 0,
        });

        let n = items.len();
        if n <= BVH_LEAF_MAX || depth >= BVH_MAX_DEPTH {
            let first = tris.len() as u32;
            for it in items.iter() {
                tris.push(it.tri);
            }
            nodes[node_idx].left_or_first = first;
            nodes[node_idx].tri_count = n as u32;
            return;
        }

        // Longest-axis centroid-midpoint partition (compact WASM footprint & fast O(N log N) build)
        let ext = [
            cent_box.max[0] - cent_box.min[0],
            cent_box.max[1] - cent_box.min[1],
            cent_box.max[2] - cent_box.min[2],
        ];
        let axis = if ext[0] >= ext[1] && ext[0] >= ext[2] {
            0
        } else if ext[1] >= ext[2] {
            1
        } else {
            2
        };
        let mid = if ext[axis] > 1e-6 {
            let split = 0.5 * (cent_box.min[axis] + cent_box.max[axis]);
            let mut i = 0usize;
            let mut j = n;
            while i < j {
                if items[i].centroid[axis] < split {
                    i += 1;
                } else {
                    j -= 1;
                    items.swap(i, j);
                }
            }
            if i == 0 || i == n { n / 2 } else { i }
        } else {
            n / 2
        };

        let (left_slice, right_slice) = items.split_at_mut(mid);
        Self::build_recursive(left_slice, depth + 1, nodes, tris);
        let right_idx = nodes.len() as u32;
        nodes[node_idx].left_or_first = right_idx;
        Self::build_recursive(right_slice, depth + 1, nodes, tris);
    }

    /// Intersects a local-space ray (`dir` may be unnormalized so `t` matches world-space distance directly).
    /// Returns `(t, unnormalized_local_normal, original_triangle_index)`.
    pub fn ray_intersect(&self, origin: Vec3, dir: Vec3, max_t: f32) -> Option<(f32, Vec3, u32)> {
        if self.nodes.is_empty() {
            return None;
        }
        let orig = [origin.x, origin.y, origin.z];
        let inv_dir = [
            if dir.x.abs() > 1e-12 { 1.0 / dir.x } else { 1e12_f32.copysign(dir.x) },
            if dir.y.abs() > 1e-12 { 1.0 / dir.y } else { 1e12_f32.copysign(dir.y) },
            if dir.z.abs() > 1e-12 { 1.0 / dir.z } else { 1e12_f32.copysign(dir.z) },
        ];

        if intersect_aabb(orig, inv_dir, self.nodes[0].min, self.nodes[0].max, max_t) == f32::INFINITY {
            return None;
        }

        let mut stack = [0u32; 32];
        let mut sp = 0usize;
        let mut curr = 0usize;
        let mut best_t = max_t;
        let mut best_tri_idx = u32::MAX;
        let mut best_n = Vec3::new(0.0, 1.0, 0.0);

        loop {
            let node = self.nodes[curr];
            if node.tri_count > 0 {
                let start = node.left_or_first as usize;
                let end = start + node.tri_count as usize;
                for tri in &self.tris[start..end] {
                    let e1 = Vec3::new(tri.e1[0], tri.e1[1], tri.e1[2]);
                    let e2 = Vec3::new(tri.e2[0], tri.e2[1], tri.e2[2]);
                    let h = dir.cross(e2);
                    let a = e1.dot(h);
                    if a.abs() < 1e-12 {
                        continue;
                    }
                    let f = 1.0 / a;
                    let s = Vec3::new(
                        origin.x - tri.v0[0],
                        origin.y - tri.v0[1],
                        origin.z - tri.v0[2],
                    );
                    let u = f * s.dot(h);
                    if !(0.0..=1.0).contains(&u) {
                        continue;
                    }
                    let q = s.cross(e1);
                    let v = f * dir.dot(q);
                    if v < 0.0 || u + v > 1.0 {
                        continue;
                    }
                    let t = f * e2.dot(q);
                    if t > 1e-5 && t < best_t {
                        best_t = t;
                        best_tri_idx = tri.orig_index;
                        best_n = e1.cross(e2);
                    }
                }
                if sp == 0 {
                    break;
                }
                sp -= 1;
                curr = stack[sp] as usize;
            } else {
                let left = curr + 1;
                let right = node.left_or_first as usize;
                let dl = intersect_aabb(orig, inv_dir, self.nodes[left].min, self.nodes[left].max, best_t);
                let dr = intersect_aabb(orig, inv_dir, self.nodes[right].min, self.nodes[right].max, best_t);

                if dl < f32::INFINITY && dr < f32::INFINITY {
                    if dl <= dr {
                        curr = left;
                        if sp < stack.len() {
                            stack[sp] = right as u32;
                            sp += 1;
                        }
                    } else {
                        curr = right;
                        if sp < stack.len() {
                            stack[sp] = left as u32;
                            sp += 1;
                        }
                    }
                } else if dl < f32::INFINITY {
                    curr = left;
                } else if dr < f32::INFINITY {
                    curr = right;
                } else if sp > 0 {
                    sp -= 1;
                    curr = stack[sp] as usize;
                } else {
                    break;
                }
            }
        }

        if best_tri_idx == u32::MAX {
            None
        } else {
            Some((best_t, best_n, best_tri_idx))
        }
    }

    pub fn triangle_count(&self) -> usize {
        self.tris.len()
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct RaycastHit {
    pub entity: EntityId,
    pub distance: f32,
    pub point: Vec3,
    pub normal: Vec3,
    /// Zero-based triangle index when hit via exact `MeshBvh`, or `-1` for bounding-sphere fallback.
    pub triangle_index: i32,
}

#[inline]
fn ray_sphere_entry_t(origin: Vec3, dir: Vec3, center: Vec3, radius: f32) -> Option<f32> {
    let oc = origin.sub(center);
    let b = oc.dot(dir);
    let c = oc.length_sq() - radius * radius;
    if c <= 0.0 {
        return Some(0.0); // Ray originates inside bounding sphere
    }
    if b > 0.0 {
        return None;
    }
    let disc = b * b - c;
    if disc < 0.0 {
        return None;
    }
    let t = -b - disc.sqrt();
    if t >= 0.0 { Some(t) } else { Some(0.0) }
}

#[inline]
fn transform_point_mat4(m: &[f32; 16], p: Vec3) -> Vec3 {
    Vec3::new(
        m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
        m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
        m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
    )
}

#[inline]
fn transform_dir_mat4(m: &[f32; 16], d: Vec3) -> Vec3 {
    Vec3::new(
        m[0] * d.x + m[4] * d.y + m[8] * d.z,
        m[1] * d.x + m[5] * d.y + m[9] * d.z,
        m[2] * d.x + m[6] * d.y + m[10] * d.z,
    )
}

pub fn raycast_nearest(world: &World, ray: Ray) -> Option<RaycastHit> {
    let dir = ray.direction.normalize();
    if dir.length_sq() < 1e-8 {
        return None;
    }
    let norm_ray = Ray { origin: ray.origin, direction: dir };

    let mut best_t = f32::INFINITY;
    let mut best_entity = EntityId::NONE;
    let mut best_normal = Vec3::new(0.0, 1.0, 0.0);
    let mut best_tri: i32 = -1;
    let max_s = world.max_slot as usize;
    let mask = FLAG_ALIVE | FLAG_VISIBLE;

    for s in 0..max_s {
        let p4 = s * 4;
        if (world.instance_meta[p4 + 2] & mask) != mask {
            continue;
        }
        let radius = world.world_bounds[p4 + 3];
        let mesh_id = world.entity_mesh_ids[s];
        let bvh_opt = if mesh_id != MESH_NONE {
            world.mesh_bvhs.get(mesh_id as usize).and_then(|b| b.as_ref())
        } else {
            None
        };

        // Broadphase bounding-sphere test (radius < 0 disables culling for dynamic skinned meshes)
        let center = Vec3::new(
            world.world_bounds[p4],
            world.world_bounds[p4 + 1],
            world.world_bounds[p4 + 2],
        );
        let sphere_t = if radius > 0.0 {
            let Some(t_entry) = ray_sphere_entry_t(norm_ray.origin, norm_ray.direction, center, radius) else {
                continue;
            };
            if t_entry >= best_t {
                continue;
            }
            Some(t_entry)
        } else if bvh_opt.is_some() {
            None
        } else {
            continue;
        };

        if let Some(bvh) = bvh_opt {
            let mbase = s * 16;
            let mut wm_arr = [0.0f32; 16];
            wm_arr.copy_from_slice(&world.world_matrices[mbase..mbase + 16]);
            let wm = Mat4(wm_arr);
            if let Some(inv) = wm.inverse() {
                let local_orig = transform_point_mat4(&inv.0, norm_ray.origin);
                let local_dir = transform_dir_mat4(&inv.0, norm_ray.direction);
                if let Some((t, local_n, tri_idx)) = bvh.ray_intersect(local_orig, local_dir, best_t) {
                    best_t = t;
                    best_entity = EntityId::new(s as u32, world.generations[s]);
                    let mut wn = wm.transform_normal(local_n);
                    if wn.dot(norm_ray.direction) > 0.0 {
                        wn = wn.scale(-1.0);
                    }
                    best_normal = wn;
                    best_tri = tri_idx as i32;
                }
            }
        } else if let Some(t) = sphere_t {
            if t > 0.0 && t < best_t {
                best_t = t;
                best_entity = EntityId::new(s as u32, world.generations[s]);
                let hit_pt = norm_ray.origin.add(norm_ray.direction.scale(t));
                best_normal = hit_pt.sub(center).normalize();
                best_tri = -1;
            }
        }
    }

    if best_entity.is_none() {
        None
    } else {
        Some(RaycastHit {
            entity: best_entity,
            distance: best_t,
            point: norm_ray.origin.add(norm_ray.direction.scale(best_t)),
            normal: best_normal,
            triangle_index: best_tri,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raycast_picks_closest_visible_entity_and_skips_hidden_or_dead() {
        let mut w = World::new(8);
        let far = w.spawn(0, 0, 1.0);
        let near = w.spawn(0, 0, 1.0);
        let hidden = w.spawn(0, 0, 1.0);
        let dead = w.spawn(0, 0, 1.0);

        w.set_position(far, 0.0, 0.0, -10.0);
        w.set_position(near, 0.0, 0.0, -5.0);
        w.set_position(hidden, 0.0, 0.0, -2.0);
        w.set_position(dead, 0.0, 0.0, -1.5);
        w.set_visible(hidden, false);
        w.despawn(dead);
        w.step();

        let ray = Ray { origin: Vec3::ZERO, direction: Vec3::new(0.0, 0.0, -1.0) };
        let hit = raycast_nearest(&w, ray).expect("expected hit on near entity");
        assert_eq!(hit.entity, near);
        assert!((hit.distance - 4.0).abs() < 1e-4);
        assert_eq!(hit.triangle_index, -1);
    }

    #[test]
    fn sah_bvh_raycast_passes_through_hollow_ring_and_hits_rotated_triangles_precisely() {
        // Build a hollow square frame in XY plane (outer [-2,2], inner hole [-1,1])
        // A ray through (0, 0) enters the bounding sphere (radius=3) but MUST MISS the mesh!
        let verts: [f32; 8 * 3] = [
            -2.0, -2.0, 0.0, // 0
             2.0, -2.0, 0.0, // 1
             2.0,  2.0, 0.0, // 2
            -2.0,  2.0, 0.0, // 3
            -1.0, -1.0, 0.0, // 4
             1.0, -1.0, 0.0, // 5
             1.0,  1.0, 0.0, // 6
            -1.0,  1.0, 0.0, // 7
        ];
        let indices: [u32; 8 * 3] = [
            0, 1, 5,  0, 5, 4, // bottom bar
            1, 2, 6,  1, 6, 5, // right bar
            2, 3, 7,  2, 7, 6, // top bar
            3, 0, 4,  3, 4, 7, // left bar
        ];

        let mut w = World::new(8);
        assert!(w.register_mesh_bvh(0, &verts, 3, &indices));
        let ring = w.spawn(0, 0, 3.0);
        w.set_entity_mesh(ring, 0);
        w.set_position(ring, 0.0, 0.0, -5.0);

        // Put a sphere target BEHIND the hollow frame at z = -10
        let behind = w.spawn(0, 0, 1.0);
        w.set_position(behind, 0.0, 0.0, -10.0);
        w.step();

        // Ray straight through center hole (0, 0) must pass cleanly through ring and hit `behind`!
        let hole_hit = raycast_nearest(
            &w,
            Ray { origin: Vec3::ZERO, direction: Vec3::new(0.0, 0.0, -1.0) },
        )
        .expect("ray through hole must hit sphere behind ring");
        assert_eq!(hole_hit.entity, behind);
        assert!((hole_hit.distance - 9.0).abs() < 1e-4);

        // Ray aimed at solid top bar (0, 1.5) must hit `ring` at exact z = -5 (distance = 5.0) with +Z normal!
        let bar_hit = raycast_nearest(
            &w,
            Ray { origin: Vec3::new(0.0, 1.5, 0.0), direction: Vec3::new(0.0, 0.0, -1.0) },
        )
        .expect("ray on solid bar must hit ring");
        assert_eq!(bar_hit.entity, ring);
        assert!((bar_hit.distance - 5.0).abs() < 1e-4);
        assert!(bar_hit.triangle_index >= 0);
        assert!((bar_hit.normal.z - 1.0).abs() < 1e-4);
    }
}
