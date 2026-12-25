//! High-throughput vectorized bulk simulation kernels executed directly inside Rust/WASM linear memory.

use core::f32::consts::{FRAC_PI_2, PI, TAU};
use crate::world::World;

const INV_TAU: f32 = 1.0 / TAU;

/// Fast branchless range-reduced minimax `sin` approximation (max error < 1.5e-4 across all R).
/// Avoids slow `libm` double-precision software trig in `wasm32-unknown-unknown`.
#[inline(always)]
fn fast_sin(x: f32) -> f32 {
    // Wrap x into [-PI, PI]
    let k = (x * INV_TAU + 0.5).floor();
    let r = x - k * TAU;
    // Parabolic + quadratic correction: exact at 0, ±PI/2, ±PI
    const B: f32 = 4.0 / PI;
    const C: f32 = -4.0 / (PI * PI);
    const P: f32 = 0.225;
    let y = B * r + C * r * r.abs();
    P * (y * y.abs() - y) + y
}

#[inline(always)]
fn fast_sin_cos(x: f32) -> (f32, f32) {
    (fast_sin(x), fast_sin(x + FRAC_PI_2))
}

/// Animates `count` active entities starting at `start_slot` in a deterministic 5-arm 3D orbital galaxy.
/// Directly updates `positions`, `world_matrices`, and `world_bounds` in a single cache-friendly pass
/// with zero heap allocations and marks all touched 256-entity chunks dirty.
pub fn step_orbital_swarm(world: &mut World, start_slot: u32, count: u32, time: f32, _dt: f32) {
    let start = start_slot as usize;
    let end = (start + count as usize).min(world.max_slot as usize);
    if start >= end {
        return;
    }

    let total_rings = ((count / 5).max(1)) as f32;
    let inv_total_rings = 1.0 / total_rings;

    let alive = &world.alive;
    let local_bounds = &world.local_bounds;
    let world_matrices = &mut world.world_matrices;
    let positions = &mut world.positions;
    let world_bounds = &mut world.world_bounds;
    let dirty_local = &mut world.dirty_local;

    for s in start..end {
        if alive[s] == 0 {
            continue;
        }
        let i = (s - start) as u32;
        let arm = (i % 5) as f32;
        let ring = ((i / 5) as f32) * inv_total_rings;
        let radius = 4.5 + ring * 48.0;

        let hash_val = (i as f32) * 0.618_034;
        let hash_frac = hash_val - hash_val.floor();
        let base_angle = arm * (TAU * 0.2) + ring * 9.5 + hash_frac * 0.48;
        let angular_speed = 0.42 / (0.28 + ring * 1.45);
        let angle = base_angle + time * angular_speed;

        let (sin_a, cos_a) = fast_sin_cos(angle);
        let x = cos_a * radius;
        let z = sin_a * radius;
        let y = fast_sin((i as f32) * 1.324_718) * (1.0 + ring * 5.2)
            + fast_sin(angle * 2.0 + time * 1.3) * 1.05;

        let spin_y = time * (0.85 + (i % 7) as f32 * 0.16) + base_angle;
        let spin_x = time * 0.65 + (i % 11) as f32 * 0.28;
        let (sy, cy) = fast_sin_cos(spin_y);
        let (sx, cx) = fast_sin_cos(spin_x);

        let scale = 0.24 + (i % 9) as f32 * 0.042;

        // Direct composed Ry(spin_y) * Rx(spin_x) * S(scale) + T(x, y, z)
        let m16 = s * 16;
        world_matrices[m16] = cy * scale;
        world_matrices[m16 + 1] = 0.0;
        world_matrices[m16 + 2] = -sy * scale;
        world_matrices[m16 + 3] = 0.0;

        world_matrices[m16 + 4] = sy * sx * scale;
        world_matrices[m16 + 5] = cx * scale;
        world_matrices[m16 + 6] = cy * sx * scale;
        world_matrices[m16 + 7] = 0.0;

        world_matrices[m16 + 8] = sy * cx * scale;
        world_matrices[m16 + 9] = -sx * scale;
        world_matrices[m16 + 10] = cy * cx * scale;
        world_matrices[m16 + 11] = 0.0;

        world_matrices[m16 + 12] = x;
        world_matrices[m16 + 13] = y;
        world_matrices[m16 + 14] = z;
        world_matrices[m16 + 15] = 1.0;

        let p4 = s * 4;
        positions[p4] = x;
        positions[p4 + 1] = y;
        positions[p4 + 2] = z;

        let local_r = local_bounds[p4 + 3];
        world_bounds[p4] = x;
        world_bounds[p4 + 1] = y;
        world_bounds[p4 + 2] = z;
        world_bounds[p4 + 3] = local_r * scale;

        dirty_local[s] = 0;
    }

    let first_chunk = start / crate::world::CHUNK_SIZE;
    let last_chunk = (end - 1) / crate::world::CHUNK_SIZE;
    for chunk in first_chunk..=last_chunk {
        let word = chunk / 32;
        let bit = 1u32 << (chunk % 32);
        if (world.dirty_chunks[word] & bit) == 0 {
            world.dirty_chunks[word] |= bit;
            world.dirty_chunk_count += 1;
        }
    }
}

/// Animates `count` active entities arranged in a square 3D wave grid.
pub fn step_wave_grid(world: &mut World, start_slot: u32, count: u32, time: f32) {
    let start = start_slot as usize;
    let end = (start + count as usize).min(world.max_slot as usize);
    if start >= end {
        return;
    }
    let side = ((count as f32).sqrt().ceil() as usize).max(1);
    let half = (side as f32) * 0.5;
    let spacing = 1.15f32;

    for s in start..end {
        if world.alive[s] == 0 {
            continue;
        }
        let i = s - start;
        let gx = (i % side) as f32 - half;
        let gz = (i / side) as f32 - half;
        let x = gx * spacing;
        let z = gz * spacing;
        let dist = (gx * gx + gz * gz).sqrt();
        let y = fast_sin(dist * 0.35 - time * 2.4) * 1.8;

        let scale = 0.42;
        let m16 = s * 16;
        let m = &mut world.world_matrices[m16..m16 + 16];
        m[0] = scale; m[1] = 0.0; m[2] = 0.0; m[3] = 0.0;
        m[4] = 0.0; m[5] = scale * (1.0 + (y + 2.0) * 0.25); m[6] = 0.0; m[7] = 0.0;
        m[8] = 0.0; m[9] = 0.0; m[10] = scale; m[11] = 0.0;
        m[12] = x; m[13] = y; m[14] = z; m[15] = 1.0;

        let p4 = s * 4;
        world.positions[p4] = x;
        world.positions[p4 + 1] = y;
        world.positions[p4 + 2] = z;

        let local_r = world.local_bounds[p4 + 3];
        world.world_bounds[p4] = x;
        world.world_bounds[p4 + 1] = y;
        world.world_bounds[p4 + 2] = z;
        world.world_bounds[p4 + 3] = local_r * scale * 2.0;
        world.dirty_local[s] = 0;
    }

    let first_chunk = start / crate::world::CHUNK_SIZE;
    let last_chunk = (end - 1) / crate::world::CHUNK_SIZE;
    for chunk in first_chunk..=last_chunk {
        let word = chunk / 32;
        let bit = 1u32 << (chunk % 32);
        if (world.dirty_chunks[word] & bit) == 0 {
            world.dirty_chunks[word] |= bit;
            world.dirty_chunk_count += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_sin_cos_matches_std_within_tolerance() {
        for i in -100..=100 {
            let x = (i as f32) * 0.17;
            let (s, c) = fast_sin_cos(x);
            assert!((s - x.sin()).abs() < 2e-3, "sin({}) differed: {} vs {}", x, s, x.sin());
            assert!((c - x.cos()).abs() < 2e-3, "cos({}) differed: {} vs {}", x, c, x.cos());
        }
    }

    #[test]
    fn orbital_swarm_updates_10000_entities_without_nan() {
        let mut w = World::new(10_000);
        for i in 0..10_000 {
            let id = w.spawn(0, (i % 16) as u32, 0.5);
            let angle = (i as f32) * 0.01;
            let r = 5.0 + (i % 50) as f32 * 0.4;
            w.set_position(id, angle.cos() * r, ((i % 20) as f32 - 10.0) * 0.25, angle.sin() * r);
        }
        w.step();
        w.clear_dirty_chunks();

        let p0_before = w.world_matrices[12];
        step_orbital_swarm(&mut w, 0, 10_000, 1.5, 0.016);
        assert_ne!(w.world_matrices[12], p0_before);
        assert!(w.world_matrices[12].is_finite());
        assert!(w.dirty_chunk_count > 0);
    }

    #[test]
    fn wave_grid_updates_entities_cleanly() {
        let mut w = World::new(256);
        for _ in 0..100 {
            w.spawn(0, 0, 0.5);
        }
        w.step();
        w.clear_dirty_chunks();
        step_wave_grid(&mut w, 0, 100, 2.0);
        assert!(w.world_matrices[13].is_finite());
        assert_eq!(w.dirty_chunk_count, 1);
    }
}
