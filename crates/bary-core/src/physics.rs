//! Zero-allocation Spatial-Hash 3D Rigid-Body Physics Kernel (`PhysicsWorld`).
//! Operates directly on `World` SoA transforms in WASM linear memory with zero JS GC.

use crate::handle::EntityId;
use crate::math::{Quat, Vec3};
use crate::world::World;

const HASH_TABLE_SIZE: usize = 8192;
const HASH_MASK: usize = HASH_TABLE_SIZE - 1;
const EMPTY_HEAD: u32 = u32::MAX;

#[derive(Clone, Copy)]
struct RigidBody {
    entity: EntityId,
    pos: Vec3,
    vel: Vec3,
    rot: Quat,
    ang_vel: Vec3,
    radius: f32,
    inv_mass: f32,
    restitution: f32,
    friction: f32,
    active: bool,
}

pub struct PhysicsWorld {
    bodies: Vec<RigidBody>,
    cell_heads: Vec<u32>,
    next_body: Vec<u32>,
    pub gravity: Vec3,
    pub floor_y: f32,
    pub arena_half_extent: f32,
    pub cell_size: f32,
    pub substeps: u32,
}

impl PhysicsWorld {
    pub fn new(initial_capacity: usize) -> Self {
        let cap = initial_capacity.max(64);
        Self {
            bodies: Vec::with_capacity(cap),
            cell_heads: vec![EMPTY_HEAD; HASH_TABLE_SIZE],
            next_body: Vec::with_capacity(cap),
            gravity: Vec3::new(0.0, -18.5, 0.0),
            floor_y: 0.0,
            arena_half_extent: 22.0,
            cell_size: 1.5,
            substeps: 2,
        }
    }

    pub fn clear(&mut self) {
        self.bodies.clear();
        self.next_body.clear();
    }

    pub fn body_count(&self) -> u32 {
        self.bodies.len() as u32
    }

    pub fn set_bounds(&mut self, floor_y: f32, arena_half_extent: f32) {
        self.floor_y = floor_y;
        self.arena_half_extent = arena_half_extent.max(2.0);
    }

    pub fn set_gravity(&mut self, gx: f32, gy: f32, gz: f32) {
        self.gravity = Vec3::new(gx, gy, gz);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_body(
        &mut self,
        entity: EntityId,
        x: f32,
        y: f32,
        z: f32,
        vx: f32,
        vy: f32,
        vz: f32,
        radius: f32,
        mass: f32,
        restitution: f32,
    ) -> u32 {
        let id = self.bodies.len() as u32;
        let inv_mass = if mass > 1e-4 { 1.0 / mass } else { 0.0 };
        self.bodies.push(RigidBody {
            entity,
            pos: Vec3::new(x, y, z),
            vel: Vec3::new(vx, vy, vz),
            rot: Quat::IDENTITY,
            ang_vel: Vec3::new(
                ((id as f32 * 1.73).sin()) * 1.5,
                ((id as f32 * 2.41).cos()) * 1.2,
                ((id as f32 * 0.91).sin()) * 1.5,
            ),
            radius: radius.max(0.05),
            inv_mass,
            restitution: restitution.clamp(0.0, 0.95),
            friction: 0.36,
            active: true,
        });
        self.next_body.push(EMPTY_HEAD);
        // Tune cell size automatically to >= 2.2x largest dynamic radius
        let desired_cell = (radius * 2.2).max(1.0);
        if desired_cell > self.cell_size {
            self.cell_size = desired_cell;
        }
        id
    }

    pub fn apply_explosion(&mut self, cx: f32, cy: f32, cz: f32, radius: f32, strength: f32) {
        let center = Vec3::new(cx, cy, cz);
        let r2 = radius * radius;
        for b in &mut self.bodies {
            if !b.active || b.inv_mass <= 0.0 {
                continue;
            }
            let diff = b.pos.sub(center);
            let d2 = diff.length_sq();
            if d2 < r2 {
                let d = d2.sqrt().max(0.08);
                let falloff = 1.0 - (d / radius);
                let dir = diff.scale(1.0 / d);
                let impulse = strength * falloff * falloff;
                b.vel = b.vel.add(dir.scale(impulse));
                b.vel.y += impulse * 0.55;
                b.ang_vel = b.ang_vel.add(Vec3::new(dir.z * impulse * 1.4, dir.x * 0.8, -dir.x * impulse * 1.4));
            }
        }
    }

    pub fn apply_vortex(&mut self, cx: f32, cy: f32, cz: f32, strength: f32, dt: f32) {
        let center = Vec3::new(cx, cy, cz);
        for b in &mut self.bodies {
            if !b.active || b.inv_mass <= 0.0 {
                continue;
            }
            let to_c = center.sub(b.pos);
            let dist = to_c.length().max(0.5);
            let pull = to_c.scale((strength * dt) / (dist * 0.45 + 1.0));
            // Tangential swirl around Y axis
            let tangent = Vec3::new(-to_c.z, 0.0, to_c.x).normalize().scale(strength * 0.65 * dt);
            b.vel = b.vel.add(pull).add(tangent);
        }
    }

    #[inline]
    fn hash_cell(cx: i32, cy: i32, cz: i32) -> usize {
        let h = (cx.wrapping_mul(73856093))
            ^ (cy.wrapping_mul(19349663))
            ^ (cz.wrapping_mul(83492791));
        (h as usize) & HASH_MASK
    }

    /// Steps 3D rigid-body physics and writes resulting poses straight into `World` SoA memory.
    pub fn step(&mut self, world: &mut World, dt: f32) {
        let n = self.bodies.len();
        if n == 0 || dt <= 0.0 {
            return;
        }
        let clamped_dt = dt.min(0.04);
        let sub = self.substeps.max(1);
        let h = clamped_dt / (sub as f32);
        let inv_cell = 1.0 / self.cell_size;
        let bound = self.arena_half_extent;
        let floor_y = self.floor_y;
        let grav = self.gravity;
        let lin_damp = 1.0 - (0.28 * h).min(0.08);
        let ang_damp = 1.0 - (0.65 * h).min(0.12);

        for _ in 0..sub {
            // 1. Symplectic Euler integration + boundary contacts
            for i in 0..n {
                let b = &mut self.bodies[i];
                if !b.active || b.inv_mass <= 0.0 {
                    continue;
                }
                b.vel = b.vel.add(grav.scale(h)).scale(lin_damp);
                b.pos = b.pos.add(b.vel.scale(h));

                // Floor contact with rolling friction spin
                let min_y = floor_y + b.radius;
                if b.pos.y < min_y {
                    b.pos.y = min_y;
                    if b.vel.y < 0.0 {
                        let vn = -b.vel.y;
                        b.vel.y = if vn > 0.6 { vn * b.restitution } else { 0.0 };
                        let drag = (1.0 - b.friction * 0.22).max(0.5);
                        b.vel.x *= drag;
                        b.vel.z *= drag;
                        // Rolling spin induced by ground velocity
                        b.ang_vel.x = b.vel.z / b.radius;
                        b.ang_vel.z = -b.vel.x / b.radius;
                    }
                }

                // Arena walls (elastic containment)
                let lim = (bound - b.radius).max(0.5);
                if b.pos.x > lim {
                    b.pos.x = lim;
                    if b.vel.x > 0.0 { b.vel.x = -b.vel.x * b.restitution; }
                } else if b.pos.x < -lim {
                    b.pos.x = -lim;
                    if b.vel.x < 0.0 { b.vel.x = -b.vel.x * b.restitution; }
                }
                if b.pos.z > lim {
                    b.pos.z = lim;
                    if b.vel.z > 0.0 { b.vel.z = -b.vel.z * b.restitution; }
                } else if b.pos.z < -lim {
                    b.pos.z = -lim;
                    if b.vel.z < 0.0 { b.vel.z = -b.vel.z * b.restitution; }
                }

                // Integrate quaternion from angular velocity
                b.ang_vel = b.ang_vel.scale(ang_damp);
                let w = b.ang_vel;
                let q = b.rot;
                let half_h = 0.5 * h;
                let dq = Quat::new(
                    w.x * q.w + w.y * q.z - w.z * q.y,
                    w.y * q.w + w.z * q.x - w.x * q.z,
                    w.z * q.w + w.x * q.y - w.y * q.x,
                    -w.x * q.x - w.y * q.y - w.z * q.z,
                );
                b.rot = Quat::new(
                    q.x + dq.x * half_h,
                    q.y + dq.y * half_h,
                    q.z + dq.z * half_h,
                    q.w + dq.w * half_h,
                )
                .normalize();
            }

            // 2. Rebuild zero-allocation spatial hash table
            self.cell_heads.fill(EMPTY_HEAD);
            for i in 0..n {
                if !self.bodies[i].active {
                    continue;
                }
                let p = self.bodies[i].pos;
                let cx = (p.x * inv_cell).floor() as i32;
                let cy = (p.y * inv_cell).floor() as i32;
                let cz = (p.z * inv_cell).floor() as i32;
                let bucket = Self::hash_cell(cx, cy, cz);
                self.next_body[i] = self.cell_heads[bucket];
                self.cell_heads[bucket] = i as u32;
            }

            // 3. Pairwise collision detection & impulse resolution across 27 neighbor cells
            for i in 0..n {
                if !self.bodies[i].active {
                    continue;
                }
                let pi = self.bodies[i].pos;
                let ri = self.bodies[i].radius;
                let imi = self.bodies[i].inv_mass;
                let cx = (pi.x * inv_cell).floor() as i32;
                let cy = (pi.y * inv_cell).floor() as i32;
                let cz = (pi.z * inv_cell).floor() as i32;

                for dz in -1..=1 {
                    for dy in -1..=1 {
                        for dx in -1..=1 {
                            let bucket = Self::hash_cell(cx + dx, cy + dy, cz + dz);
                            let mut cur = self.cell_heads[bucket];
                            while cur != EMPTY_HEAD {
                                let j = cur as usize;
                                cur = self.next_body[j];
                                if j <= i || !self.bodies[j].active {
                                    continue;
                                }
                                let imj = self.bodies[j].inv_mass;
                                let inv_sum = imi + imj;
                                if inv_sum <= 0.0 {
                                    continue;
                                }

                                let pj = self.bodies[j].pos;
                                let min_dist = ri + self.bodies[j].radius;
                                let diff = pj.sub(pi);
                                let d2 = diff.length_sq();
                                if d2 >= min_dist * min_dist {
                                    continue;
                                }

                                let dist = d2.sqrt();
                                let normal = if dist > 1e-5 {
                                    diff.scale(1.0 / dist)
                                } else {
                                    Vec3::new(0.0, 1.0, 0.0)
                                };
                                let penetration = min_dist - dist;

                                // Positional separation (Baumgarte)
                                let corr = normal.scale((penetration * 0.78) / inv_sum);
                                if imi > 0.0 {
                                    self.bodies[i].pos = self.bodies[i].pos.sub(corr.scale(imi));
                                }
                                if imj > 0.0 {
                                    self.bodies[j].pos = self.bodies[j].pos.add(corr.scale(imj));
                                }

                                // Relative velocity along collision normal
                                let rv = self.bodies[j].vel.sub(self.bodies[i].vel);
                                let vel_along_n = rv.dot(normal);
                                if vel_along_n < 0.0 {
                                    let e = self.bodies[i].restitution.min(self.bodies[j].restitution);
                                    let j_imp = (-(1.0 + e) * vel_along_n) / inv_sum;
                                    let imp_vec = normal.scale(j_imp);
                                    if imi > 0.0 {
                                        self.bodies[i].vel = self.bodies[i].vel.sub(imp_vec.scale(imi));
                                    }
                                    if imj > 0.0 {
                                        self.bodies[j].vel = self.bodies[j].vel.add(imp_vec.scale(imj));
                                    }

                                    // Tangential friction impulse + angular kick
                                    let tangent = rv.sub(normal.scale(vel_along_n));
                                    let t_len = tangent.length();
                                    if t_len > 1e-4 {
                                        let t_dir = tangent.scale(1.0 / t_len);
                                        let mu = 0.25;
                                        let jt = (-rv.dot(t_dir) / inv_sum).clamp(-j_imp * mu, j_imp * mu);
                                        let f_vec = t_dir.scale(jt);
                                        if imi > 0.0 {
                                            self.bodies[i].vel = self.bodies[i].vel.sub(f_vec.scale(imi));
                                            self.bodies[i].ang_vel = self.bodies[i]
                                                .ang_vel
                                                .add(normal.cross(f_vec).scale(imi * 0.7));
                                        }
                                        if imj > 0.0 {
                                            self.bodies[j].vel = self.bodies[j].vel.add(f_vec.scale(imj));
                                            self.bodies[j].ang_vel = self.bodies[j]
                                                .ang_vel
                                                .sub(normal.cross(f_vec).scale(imj * 0.7));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 4. Write final body poses directly into `World` SoA arrays (zero-copy!)
        for b in &self.bodies {
            if !b.active {
                continue;
            }
            world.set_position(b.entity, b.pos.x, b.pos.y, b.pos.z);
            world.set_rotation(b.entity, b.rot.x, b.rot.y, b.rot.z, b.rot.w);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rigid_bodies_collide_bounce_and_respond_to_explosions() {
        let mut world = World::new(32);
        let mut phys = PhysicsWorld::new(32);
        phys.set_bounds(0.0, 20.0);

        let e0 = world.spawn(0, 0, 0.5);
        let e1 = world.spawn(0, 0, 0.5);
        phys.add_body(e0, -0.6, 2.0, 0.0, 5.0, 0.0, 0.0, 0.5, 1.0, 0.8);
        phys.add_body(e1, 0.6, 2.0, 0.0, -5.0, 0.0, 0.0, 0.5, 1.0, 0.8);

        for _ in 0..30 {
            phys.step(&mut world, 0.016);
        }
        world.step();

        // After head-on collision, bodies must rebound apart and never sink below floor_y + radius
        let p0 = world.world_position(e0).unwrap();
        let p1 = world.world_position(e1).unwrap();
        assert!(p0.x < p1.x);
        assert!(p0.y >= 0.49 && p1.y >= 0.49);

        phys.apply_explosion(0.0, 0.0, 0.0, 10.0, 20.0);
        phys.step(&mut world, 0.016);
        assert!(phys.bodies[0].vel.y > 1.0);
    }

    #[test]
    fn spatial_hash_handles_1500_dynamic_bodies_cleanly() {
        let mut world = World::new(2048);
        let mut phys = PhysicsWorld::new(2048);
        for i in 0..1500u32 {
            let e = world.spawn(0, 0, 0.4);
            let gx = (i % 15) as f32 * 0.95 - 7.0;
            let gy = ((i / 225) as f32) * 0.95 + 1.0;
            let gz = ((i / 15) % 15) as f32 * 0.95 - 7.0;
            phys.add_body(e, gx, gy, gz, 0.0, 0.0, 0.0, 0.42, 1.0, 0.45);
        }
        phys.step(&mut world, 0.016);
        world.step();
        let pos = world.world_position(phys.bodies[1499].entity).unwrap();
        assert!(pos.x.is_finite() && pos.y.is_finite() && pos.z.is_finite());
    }
}
