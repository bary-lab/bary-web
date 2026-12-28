//! Structure-of-Arrays (SoA) Scene World with generational handles, depth-ordered hierarchy
//! propagation, 256-entity dirty chunk bitsets, and O(1) DrawGroup batch accounting.

use crate::handle::EntityId;
use crate::math::{Mat4, Quat, Vec3};
use crate::raycast::MeshBvh;

pub const CHUNK_SIZE: usize = 256;
pub const BATCH_NONE: u32 = u32::MAX;
pub const SKIN_NONE: u32 = u32::MAX;
pub const MESH_NONE: u32 = u32::MAX;

/// Entity flags packed into `instance_meta[slot * 4 + 2]`.
pub const FLAG_ALIVE: u32 = 1 << 0;
pub const FLAG_VISIBLE: u32 = 1 << 1;
pub const FLAG_CAST_SHADOW: u32 = 1 << 2;
/// Set automatically when `world_matrix.determinant3x3() < 0.0` (mirrored/negative-scale transform).
pub const FLAG_NEGATIVE_SCALE: u32 = 1 << 3;

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct StepStats {
    pub active_count: u32,
    pub max_slot: u32,
    pub dirty_chunk_count: u32,
}

pub struct World {
    pub capacity: usize,
    pub active_count: u32,
    pub max_slot: u32,
    pub max_depth: u16,

    pub generations: Vec<u16>,
    pub alive: Vec<u8>,
    pub free_list: Vec<u32>,

    // Local TRS (stride 4 f32 for SIMD/alignment)
    pub positions: Vec<f32>,
    pub rotations: Vec<f32>,
    pub scales: Vec<f32>,
    pub local_bounds: Vec<f32>,

    // GPU-ready output buffers
    pub world_matrices: Vec<f32>, // stride 16 f32
    pub world_bounds: Vec<f32>,   // stride 4 f32
    pub instance_meta: Vec<u32>,  // stride 4 u32: [batch_id, material_id, flags, skin_offset]

    // Hierarchy
    pub parents: Vec<u32>,
    pub child_counts: Vec<u32>,
    pub depths: Vec<u16>,
    pub dirty_local: Vec<u8>,
    pub updated_this_frame: Vec<u8>,

    // Dirty 256-entity chunks bitset
    pub dirty_chunks: Vec<u32>,
    pub dirty_chunk_count: u32,
    pub meta_dirty: u8,

    // Exact active renderable counts per batch_id
    pub batch_counts: Vec<u32>,

    // Optional triangle-level SAH-BVH2 mesh raycast acceleration
    pub entity_mesh_ids: Vec<u32>,
    pub mesh_bvhs: Vec<Option<MeshBvh>>,
}

impl World {
    pub fn new(initial_capacity: usize) -> Self {
        let mut world = Self {
            capacity: 0,
            active_count: 0,
            max_slot: 0,
            max_depth: 0,
            generations: Vec::new(),
            alive: Vec::new(),
            free_list: Vec::new(),
            positions: Vec::new(),
            rotations: Vec::new(),
            scales: Vec::new(),
            local_bounds: Vec::new(),
            world_matrices: Vec::new(),
            world_bounds: Vec::new(),
            instance_meta: Vec::new(),
            parents: Vec::new(),
            child_counts: Vec::new(),
            depths: Vec::new(),
            dirty_local: Vec::new(),
            updated_this_frame: Vec::new(),
            dirty_chunks: Vec::new(),
            dirty_chunk_count: 0,
            meta_dirty: 1,
            batch_counts: Vec::new(),
            entity_mesh_ids: Vec::new(),
            mesh_bvhs: Vec::new(),
        };
        world.ensure_capacity(initial_capacity.max(256));
        world
    }

    pub fn ensure_capacity(&mut self, min_capacity: usize) {
        if min_capacity <= self.capacity {
            return;
        }
        let mut new_cap = if self.capacity == 0 { 256 } else { self.capacity };
        while new_cap < min_capacity {
            new_cap *= 2;
        }
        let max_allowed = EntityId::MAX_SLOTS as usize;
        if new_cap > max_allowed {
            new_cap = max_allowed;
        }
        let added = new_cap - self.capacity;

        self.generations.resize(new_cap, 1);
        self.alive.resize(new_cap, 0);
        self.positions.resize(new_cap * 4, 0.0);

        let old_rot_len = self.rotations.len();
        self.rotations.resize(new_cap * 4, 0.0);
        for i in (old_rot_len..new_cap * 4).step_by(4) {
            self.rotations[i + 3] = 1.0;
        }

        let old_scale_len = self.scales.len();
        self.scales.resize(new_cap * 4, 1.0);
        let _ = old_scale_len;

        self.local_bounds.resize(new_cap * 4, 0.0);

        let old_mat_len = self.world_matrices.len();
        self.world_matrices.resize(new_cap * 16, 0.0);
        for i in (old_mat_len..new_cap * 16).step_by(16) {
            self.world_matrices[i] = 1.0;
            self.world_matrices[i + 5] = 1.0;
            self.world_matrices[i + 10] = 1.0;
            self.world_matrices[i + 15] = 1.0;
        }

        self.world_bounds.resize(new_cap * 4, 0.0);
        self.instance_meta.resize(new_cap * 4, 0);
        self.parents.resize(new_cap, u32::MAX);
        self.child_counts.resize(new_cap, 0);
        self.depths.resize(new_cap, 0);
        self.dirty_local.resize(new_cap, 0);
        self.updated_this_frame.resize(new_cap, 0);
        self.entity_mesh_ids.resize(new_cap, MESH_NONE);

        let total_chunks = new_cap.div_ceil(CHUNK_SIZE);
        let words = total_chunks.div_ceil(32);
        self.dirty_chunks.resize(words, 0);

        let _ = added;
        self.capacity = new_cap;
    }

    #[inline]
    fn ensure_batch_slot(&mut self, batch_id: u32) {
        if batch_id == BATCH_NONE {
            return;
        }
        let idx = batch_id as usize;
        if idx >= self.batch_counts.len() {
            self.batch_counts.resize(idx + 1, 0);
        }
    }

    #[inline]
    pub fn mark_chunk_dirty_for_slot(&mut self, slot: usize) {
        let chunk = slot / CHUNK_SIZE;
        let word = chunk / 32;
        let bit = 1u32 << (chunk % 32);
        if (self.dirty_chunks[word] & bit) == 0 {
            self.dirty_chunks[word] |= bit;
            self.dirty_chunk_count += 1;
        }
    }

    #[inline]
    fn resolve_alive_slot(&self, id: EntityId) -> Option<usize> {
        if id.is_none() {
            return None;
        }
        let slot = id.slot() as usize;
        if slot >= self.capacity {
            return None;
        }
        if self.alive[slot] == 1 && self.generations[slot] == id.generation() {
            Some(slot)
        } else {
            None
        }
    }

    pub fn spawn(&mut self, batch_id: u32, material_id: u32, local_radius: f32) -> EntityId {
        let slot = if let Some(reused) = self.free_list.pop() {
            reused
        } else {
            let next = self.max_slot;
            if (next as usize) >= self.capacity {
                self.ensure_capacity((next as usize) + 1);
            }
            self.max_slot = next + 1;
            next
        };

        let s = slot as usize;
        let gen = self.generations[s];
        let id = EntityId::new(slot, gen);

        self.alive[s] = 1;
        self.active_count += 1;

        let p4 = s * 4;
        self.positions[p4] = 0.0;
        self.positions[p4 + 1] = 0.0;
        self.positions[p4 + 2] = 0.0;
        self.positions[p4 + 3] = 0.0;

        self.rotations[p4] = 0.0;
        self.rotations[p4 + 1] = 0.0;
        self.rotations[p4 + 2] = 0.0;
        self.rotations[p4 + 3] = 1.0;

        self.scales[p4] = 1.0;
        self.scales[p4 + 1] = 1.0;
        self.scales[p4 + 2] = 1.0;
        self.scales[p4 + 3] = 1.0;

        self.local_bounds[p4] = 0.0;
        self.local_bounds[p4 + 1] = 0.0;
        self.local_bounds[p4 + 2] = 0.0;
        self.local_bounds[p4 + 3] = local_radius;

        let flags = if batch_id == BATCH_NONE {
            FLAG_ALIVE
        } else {
            FLAG_ALIVE | FLAG_VISIBLE | FLAG_CAST_SHADOW
        };
        self.instance_meta[p4] = batch_id;
        self.instance_meta[p4 + 1] = material_id;
        self.instance_meta[p4 + 2] = flags;
        self.instance_meta[p4 + 3] = SKIN_NONE;

        self.parents[s] = u32::MAX;
        self.child_counts[s] = 0;
        self.depths[s] = 0;
        self.dirty_local[s] = 1;
        self.entity_mesh_ids[s] = MESH_NONE;

        if batch_id != BATCH_NONE {
            self.ensure_batch_slot(batch_id);
            self.batch_counts[batch_id as usize] += 1;
        }
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        id
    }

    /// Spawns `count` entities in a single fast call and returns the starting slot index if contiguous
    /// (always grows sequentially when `free_list` is empty). Returns the first spawned `EntityId`.
    pub fn spawn_batch_into(
        &mut self,
        count: u32,
        batch_id: u32,
        material_id: u32,
        local_radius: f32,
        out_ids: &mut [u32],
    ) -> u32 {
        let n = count.min(out_ids.len() as u32);
        if n == 0 {
            return 0;
        }
        let needed = (self.max_slot as usize) + (n as usize);
        if needed > self.capacity {
            self.ensure_capacity(needed);
        }
        for out_id in out_ids.iter_mut().take(n as usize) {
            *out_id = self.spawn(batch_id, material_id, local_radius).0;
        }
        n
    }

    pub fn despawn(&mut self, id: EntityId) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else {
            return false;
        };

        let p4 = s * 4;
        let old_batch = self.instance_meta[p4];
        if old_batch != BATCH_NONE && (old_batch as usize) < self.batch_counts.len() {
            self.batch_counts[old_batch as usize] = self.batch_counts[old_batch as usize].saturating_sub(1);
        }

        // Decrement old parent's child count in O(1)
        let old_parent = self.parents[s];
        if old_parent != u32::MAX && (old_parent as usize) < self.capacity {
            self.child_counts[old_parent as usize] = self.child_counts[old_parent as usize].saturating_sub(1);
        }

        // Only scan for children if this entity actually has children (O(1) for all leaf/flat entities!)
        let slot_u32 = s as u32;
        if self.child_counts[s] > 0 {
            let max_s = self.max_slot as usize;
            for c in 0..max_s {
                if self.alive[c] == 1 && self.parents[c] == slot_u32 {
                    self.parents[c] = u32::MAX;
                    self.depths[c] = 0;
                    self.dirty_local[c] = 1;
                }
            }
            self.child_counts[s] = 0;
            self.recompute_all_depths();
        }

        self.alive[s] = 0;
        self.active_count = self.active_count.saturating_sub(1);
        self.generations[s] = EntityId::next_generation(self.generations[s]);
        self.instance_meta[p4] = BATCH_NONE;
        self.instance_meta[p4 + 2] = 0; // clear FLAG_ALIVE & FLAG_VISIBLE for GPU cull
        self.instance_meta[p4 + 3] = SKIN_NONE;
        self.parents[s] = u32::MAX;
        self.child_counts[s] = 0;
        self.depths[s] = 0;
        self.dirty_local[s] = 0;
        self.entity_mesh_ids[s] = MESH_NONE;
        self.free_list.push(slot_u32);
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    #[inline]
    pub fn is_alive(&self, id: EntityId) -> bool {
        self.resolve_alive_slot(id).is_some()
    }

    /// Registers (or replaces) a triangle-level SAH-BVH2 acceleration structure for `mesh_id`.
    pub fn register_mesh_bvh(
        &mut self,
        mesh_id: u32,
        vertices: &[f32],
        stride_floats: usize,
        indices: &[u32],
    ) -> bool {
        let Some(bvh) = MeshBvh::build(vertices, stride_floats, indices) else {
            return false;
        };
        let idx = mesh_id as usize;
        if idx >= self.mesh_bvhs.len() {
            self.mesh_bvhs.resize(idx + 1, None);
        }
        self.mesh_bvhs[idx] = Some(bvh);
        true
    }

    /// Associates a live entity with a registered `mesh_id` for exact triangle-level BVH raycasting.
    pub fn set_entity_mesh(&mut self, id: EntityId, mesh_id: u32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else {
            return false;
        };
        self.entity_mesh_ids[s] = mesh_id;
        true
    }

    pub fn set_position(&mut self, id: EntityId, x: f32, y: f32, z: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        self.positions[p4] = x;
        self.positions[p4 + 1] = y;
        self.positions[p4 + 2] = z;
        self.dirty_local[s] = 1;
        true
    }

    pub fn set_rotation(&mut self, id: EntityId, x: f32, y: f32, z: f32, w: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        self.rotations[p4] = x;
        self.rotations[p4 + 1] = y;
        self.rotations[p4 + 2] = z;
        self.rotations[p4 + 3] = w;
        self.dirty_local[s] = 1;
        true
    }

    pub fn rotate_euler_delta(&mut self, id: EntityId, dyaw: f32, dpitch: f32, droll: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        let cur = Quat::new(
            self.rotations[p4],
            self.rotations[p4 + 1],
            self.rotations[p4 + 2],
            self.rotations[p4 + 3],
        );
        let delta = Quat::from_euler_yxz(dyaw, dpitch, droll);
        let next = cur.mul(delta).normalize();
        self.rotations[p4] = next.x;
        self.rotations[p4 + 1] = next.y;
        self.rotations[p4 + 2] = next.z;
        self.rotations[p4 + 3] = next.w;
        self.dirty_local[s] = 1;
        true
    }

    pub fn set_scale(&mut self, id: EntityId, x: f32, y: f32, z: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        self.scales[p4] = x;
        self.scales[p4 + 1] = y;
        self.scales[p4 + 2] = z;
        self.dirty_local[s] = 1;
        true
    }

    pub fn blend_position(&mut self, id: EntityId, x: f32, y: f32, z: f32, weight: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        let w = weight.clamp(0.0, 1.0);
        let iw = 1.0 - w;
        self.positions[p4] = self.positions[p4] * iw + x * w;
        self.positions[p4 + 1] = self.positions[p4 + 1] * iw + y * w;
        self.positions[p4 + 2] = self.positions[p4 + 2] * iw + z * w;
        self.dirty_local[s] = 1;
        true
    }

    pub fn blend_rotation(&mut self, id: EntityId, target: Quat, weight: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        let cur = Quat::new(
            self.rotations[p4],
            self.rotations[p4 + 1],
            self.rotations[p4 + 2],
            self.rotations[p4 + 3],
        );
        let q = cur.slerp(target, weight.clamp(0.0, 1.0));
        self.rotations[p4] = q.x;
        self.rotations[p4 + 1] = q.y;
        self.rotations[p4 + 2] = q.z;
        self.rotations[p4 + 3] = q.w;
        self.dirty_local[s] = 1;
        true
    }

    pub fn blend_scale(&mut self, id: EntityId, x: f32, y: f32, z: f32, weight: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        let w = weight.clamp(0.0, 1.0);
        let iw = 1.0 - w;
        self.scales[p4] = self.scales[p4] * iw + x * w;
        self.scales[p4 + 1] = self.scales[p4 + 1] * iw + y * w;
        self.scales[p4 + 2] = self.scales[p4 + 2] * iw + z * w;
        self.dirty_local[s] = 1;
        true
    }

    pub fn set_local_bounds(&mut self, id: EntityId, cx: f32, cy: f32, cz: f32, radius: f32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        self.local_bounds[p4] = cx;
        self.local_bounds[p4 + 1] = cy;
        self.local_bounds[p4 + 2] = cz;
        self.local_bounds[p4 + 3] = radius;
        self.dirty_local[s] = 1;
        true
    }

    pub fn set_material(&mut self, id: EntityId, material_id: u32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        self.instance_meta[s * 4 + 1] = material_id;
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    pub fn set_batch(&mut self, id: EntityId, batch_id: u32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let p4 = s * 4;
        let old_batch = self.instance_meta[p4];
        if old_batch == batch_id {
            return true;
        }
        if old_batch != BATCH_NONE && (old_batch as usize) < self.batch_counts.len() {
            self.batch_counts[old_batch as usize] = self.batch_counts[old_batch as usize].saturating_sub(1);
        }
        self.instance_meta[p4] = batch_id;
        if batch_id != BATCH_NONE {
            self.ensure_batch_slot(batch_id);
            self.batch_counts[batch_id as usize] += 1;
            self.instance_meta[p4 + 2] |= FLAG_VISIBLE | FLAG_CAST_SHADOW;
        } else {
            self.instance_meta[p4 + 2] &= !(FLAG_VISIBLE | FLAG_CAST_SHADOW);
        }
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    pub fn set_visible(&mut self, id: EntityId, visible: bool) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let flags_idx = s * 4 + 2;
        if visible {
            self.instance_meta[flags_idx] |= FLAG_VISIBLE;
        } else {
            self.instance_meta[flags_idx] &= !FLAG_VISIBLE;
        }
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    pub fn set_cast_shadow(&mut self, id: EntityId, cast_shadow: bool) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        let flags_idx = s * 4 + 2;
        if cast_shadow {
            self.instance_meta[flags_idx] |= FLAG_CAST_SHADOW;
        } else {
            self.instance_meta[flags_idx] &= !FLAG_CAST_SHADOW;
        }
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    pub fn set_skin_offset(&mut self, id: EntityId, skin_offset: u32) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        self.instance_meta[s * 4 + 3] = skin_offset;
        self.meta_dirty = 1;
        self.mark_chunk_dirty_for_slot(s);
        true
    }

    pub fn set_parent(&mut self, child: EntityId, parent: EntityId) -> bool {
        let Some(c) = self.resolve_alive_slot(child) else { return false };
        if parent.is_none() {
            let old_p = self.parents[c];
            if old_p != u32::MAX && (old_p as usize) < self.capacity {
                self.child_counts[old_p as usize] = self.child_counts[old_p as usize].saturating_sub(1);
            }
            self.parents[c] = u32::MAX;
            self.recompute_all_depths();
            self.dirty_local[c] = 1;
            return true;
        }
        let Some(p) = self.resolve_alive_slot(parent) else { return false };
        if c == p {
            return false;
        }
        // Cycle detection: walk ancestors of `p`
        let mut cursor = p;
        let mut guard = 0usize;
        while cursor != u32::MAX as usize && guard <= self.capacity {
            if cursor == c {
                return false;
            }
            let next = self.parents[cursor];
            if next == u32::MAX {
                break;
            }
            cursor = next as usize;
            guard += 1;
        }

        let old_p = self.parents[c];
        if old_p != u32::MAX && (old_p as usize) < self.capacity {
            self.child_counts[old_p as usize] = self.child_counts[old_p as usize].saturating_sub(1);
        }
        self.parents[c] = p as u32;
        self.child_counts[p] += 1;
        self.recompute_all_depths();
        self.dirty_local[c] = 1;
        true
    }

    fn recompute_all_depths(&mut self) {
        let max_s = self.max_slot as usize;
        let mut max_d: u16 = 0;
        for s in 0..max_s {
            if self.alive[s] == 0 {
                self.depths[s] = 0;
                continue;
            }
            let mut d: u16 = 0;
            let mut cur = self.parents[s];
            while cur != u32::MAX && (cur as usize) < max_s && d < 64 {
                d += 1;
                cur = self.parents[cur as usize];
            }
            self.depths[s] = d;
            if d > max_d {
                max_d = d;
            }
        }
        self.max_depth = max_d;
    }

    pub fn mark_slot_dirty(&mut self, slot: u32) {
        let s = slot as usize;
        if s < self.capacity && self.alive[s] == 1 {
            self.dirty_local[s] = 1;
        }
    }

    pub fn mark_all_dirty(&mut self) {
        let max_s = self.max_slot as usize;
        for s in 0..max_s {
            if self.alive[s] == 1 {
                self.dirty_local[s] = 1;
            }
        }
    }

    pub fn clear_dirty_chunks(&mut self) {
        if self.dirty_chunk_count == 0 {
            return;
        }
        self.dirty_chunks.fill(0);
        self.dirty_chunk_count = 0;
    }

    #[inline]
    fn write_world_transform_and_bounds(&mut self, s: usize, world: Mat4) {
        let m16 = s * 16;
        self.world_matrices[m16..m16 + 16].copy_from_slice(&world.0);

        let p4 = s * 4;
        let local_center = Vec3::new(
            self.local_bounds[p4],
            self.local_bounds[p4 + 1],
            self.local_bounds[p4 + 2],
        );
        let local_radius = self.local_bounds[p4 + 3];
        let world_center = world.transform_point(local_center);
        let world_radius = local_radius * world.max_scale_factor();

        self.world_bounds[p4] = world_center.x;
        self.world_bounds[p4 + 1] = world_center.y;
        self.world_bounds[p4 + 2] = world_center.z;
        self.world_bounds[p4 + 3] = world_radius;

        let flags_idx = p4 + 2;
        let prev_flags = self.instance_meta[flags_idx];
        let next_flags = if world.determinant3x3() < 0.0 {
            prev_flags | FLAG_NEGATIVE_SCALE
        } else {
            prev_flags & !FLAG_NEGATIVE_SCALE
        };
        if next_flags != prev_flags {
            self.instance_meta[flags_idx] = next_flags;
            self.meta_dirty = 1;
        }
    }

    #[inline]
    fn compute_local_matrix(&self, s: usize) -> Mat4 {
        let p4 = s * 4;
        Mat4::from_trs(
            Vec3::new(self.positions[p4], self.positions[p4 + 1], self.positions[p4 + 2]),
            Quat::new(
                self.rotations[p4],
                self.rotations[p4 + 1],
                self.rotations[p4 + 2],
                self.rotations[p4 + 3],
            ),
            Vec3::new(self.scales[p4], self.scales[p4 + 1], self.scales[p4 + 2]),
        )
    }

    pub fn step(&mut self) -> StepStats {
        let max_s = self.max_slot as usize;
        if self.max_depth == 0 {
            // Ultra-fast flat linear pass (zero hierarchy overhead)
            for s in 0..max_s {
                if self.alive[s] == 1 && self.dirty_local[s] == 1 {
                    let local = self.compute_local_matrix(s);
                    self.write_world_transform_and_bounds(s, local);
                    self.dirty_local[s] = 0;
                    self.mark_chunk_dirty_for_slot(s);
                }
            }
        } else {
            // Depth-ordered non-recursive hierarchy propagation
            for s in 0..max_s {
                self.updated_this_frame[s] = 0;
                if self.alive[s] == 1 && self.depths[s] == 0 && self.dirty_local[s] == 1 {
                    let local = self.compute_local_matrix(s);
                    self.write_world_transform_and_bounds(s, local);
                    self.dirty_local[s] = 0;
                    self.updated_this_frame[s] = 1;
                    self.mark_chunk_dirty_for_slot(s);
                }
            }

            for depth in 1..=self.max_depth {
                for s in 0..max_s {
                    if self.alive[s] == 1 && self.depths[s] == depth {
                        let parent_slot = self.parents[s] as usize;
                        let parent_updated = parent_slot < max_s && self.updated_this_frame[parent_slot] == 1;
                        if self.dirty_local[s] == 1 || parent_updated {
                            let local = self.compute_local_matrix(s);
                            let pm16 = parent_slot * 16;
                            let mut parent_arr = [0.0f32; 16];
                            parent_arr.copy_from_slice(&self.world_matrices[pm16..pm16 + 16]);
                            let world = Mat4(parent_arr).mul(local);
                            self.write_world_transform_and_bounds(s, world);
                            self.dirty_local[s] = 0;
                            self.updated_this_frame[s] = 1;
                            self.mark_chunk_dirty_for_slot(s);
                        }
                    }
                }
            }
        }

        StepStats {
            active_count: self.active_count,
            max_slot: self.max_slot,
            dirty_chunk_count: self.dirty_chunk_count,
        }
    }

    pub fn world_matrix(&self, id: EntityId) -> Option<Mat4> {
        let s = self.resolve_alive_slot(id)?;
        let m16 = s * 16;
        let mut arr = [0.0f32; 16];
        arr.copy_from_slice(&self.world_matrices[m16..m16 + 16]);
        Some(Mat4(arr))
    }

    pub fn world_position(&self, id: EntityId) -> Option<Vec3> {
        let s = self.resolve_alive_slot(id)?;
        let m16 = s * 16;
        Some(Vec3::new(
            self.world_matrices[m16 + 12],
            self.world_matrices[m16 + 13],
            self.world_matrices[m16 + 14],
        ))
    }

    #[inline]
    pub fn is_negative_scale(&self, id: EntityId) -> bool {
        let Some(s) = self.resolve_alive_slot(id) else { return false };
        (self.instance_meta[s * 4 + 2] & FLAG_NEGATIVE_SCALE) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::FRAC_PI_2;

    fn approx(a: f32, b: f32, eps: f32) -> bool { (a - b).abs() <= eps }

    #[test]
    fn spawn_despawn_and_generational_aba_safety() {
        let mut w = World::new(8);
        let e1 = w.spawn(0, 1, 1.0);
        let e2 = w.spawn(0, 2, 1.0);
        assert!(w.is_alive(e1));
        assert!(w.is_alive(e2));
        assert_eq!(w.active_count, 2);
        assert_eq!(w.batch_counts[0], 2);

        assert!(w.despawn(e1));
        assert!(!w.is_alive(e1));
        assert!(!w.despawn(e1));
        assert_eq!(w.active_count, 1);
        assert_eq!(w.batch_counts[0], 1);

        let e3 = w.spawn(1, 3, 1.0);
        assert_eq!(e3.slot(), e1.slot());
        assert_ne!(e3.generation(), e1.generation());
        assert!(!w.is_alive(e1));
        assert!(w.is_alive(e3));
        assert!(!w.set_position(e1, 99.0, 0.0, 0.0));
        assert_eq!(w.batch_counts[1], 1);
    }

    #[test]
    fn multi_level_hierarchy_propagates_transforms_and_bounds() {
        let mut w = World::new(16);
        let root = w.spawn(0, 0, 1.0);
        let mid = w.spawn(0, 0, 1.0);
        let leaf = w.spawn(0, 0, 0.5);

        assert!(w.set_parent(mid, root));
        assert!(w.set_parent(leaf, mid));
        assert!(!w.set_parent(root, leaf));

        w.set_position(root, 10.0, 0.0, 0.0);
        let q = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2);
        w.set_rotation(root, q.x, q.y, q.z, q.w);
        w.set_scale(root, 2.0, 2.0, 2.0);
        w.set_position(mid, 1.0, 0.0, 0.0);
        w.set_position(leaf, 0.0, 3.0, 0.0);

        w.step();
        let leaf_pos = w.world_position(leaf).unwrap();
        assert!(approx(leaf_pos.x, 10.0, 1e-4));
        assert!(approx(leaf_pos.y, 6.0, 1e-4));
        assert!(approx(leaf_pos.z, -2.0, 1e-4));
    }

    #[test]
    fn dirty_chunks_track_exact_256_entity_ranges() {
        let mut w = World::new(600);
        let mut ids = Vec::with_capacity(400);
        for _ in 0..400 {
            ids.push(w.spawn(0, 0, 1.0));
        }
        let s1 = w.step();
        assert_eq!(s1.active_count, 400);
        assert_eq!(s1.dirty_chunk_count, 2);
        w.clear_dirty_chunks();

        let s2 = w.step();
        assert_eq!(s2.dirty_chunk_count, 0);

        w.set_position(ids[300], 5.0, 6.0, 7.0);
        let s3 = w.step();
        assert_eq!(s3.dirty_chunk_count, 1);
        assert_eq!(w.dirty_chunks[0] & 0b11, 0b10);
    }

    #[test]
    fn batch_counts_stay_exact_across_batch_reassignment() {
        let mut w = World::new(8);
        let a = w.spawn(0, 0, 1.0);
        let b = w.spawn(0, 0, 1.0);
        assert_eq!(w.batch_counts[0], 2);
        assert!(w.set_batch(a, 2));
        assert_eq!(w.batch_counts[0], 1);
        assert_eq!(w.batch_counts[2], 1);
        assert!(w.despawn(b));
        assert_eq!(w.batch_counts[0], 0);
        assert_eq!(w.batch_counts[2], 1);
    }

    #[test]
    fn negative_scale_flag_tracks_direct_inherited_and_double_reflection_parity() {
        let mut w = World::new(16);
        let parent = w.spawn(0, 0, 1.0);
        let child = w.spawn(0, 0, 1.0);
        assert!(w.set_parent(child, parent));

        w.step();
        assert!(!w.is_negative_scale(parent));
        assert!(!w.is_negative_scale(child));

        // Mirror parent along X: both parent and child now have negative world determinant
        w.set_scale(parent, -1.0, 1.0, 1.0);
        w.step();
        assert!(w.is_negative_scale(parent));
        assert!(w.is_negative_scale(child));
        assert_ne!(w.instance_meta[child.slot() as usize * 4 + 2] & FLAG_NEGATIVE_SCALE, 0);

        // Mirror child along Y too: (-1) * (-1) = +1 -> child determinant becomes positive!
        w.set_scale(child, 1.0, -2.0, 1.0);
        w.step();
        assert!(w.is_negative_scale(parent));
        assert!(!w.is_negative_scale(child));
        assert_eq!(w.instance_meta[child.slot() as usize * 4 + 2] & FLAG_NEGATIVE_SCALE, 0);
    }
}
