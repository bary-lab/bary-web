//! High-throughput vectorized bulk simulation kernels executed directly inside Rust/WASM linear memory.

use core::f32::consts::TAU;
use crate::world::World;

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

    for s in start..end {
        if world.alive[s] == 0 {
            continue;
        }
        let i = (s - start) as u32;
        let arm = (i % 5) as f32;
        let ring = ((i / 5) as f32) * inv_total_rings;
        let radius = 4.5 + ring * 48.0;

        let hash_frac = (i as f32 * 0.618_034).fract();
        let base_angle = arm * (TAU * 0.2) + ring * 9.5 + hash_frac * 0.48;
        let angular_speed = 0.42 / (0.28 + ring * 1.45);
        let angle = base_angle + time * angular_speed;

        let (sin_a, cos_a) = angle.sin_cos();
        let x = cos_a * radius;
        let z = sin_a * radius;
        let y = (i as f32 * 1.324_718).sin() * (1.0 + ring * 5.2)
            + (angle * 2.0 + time * 1.3).sin() * 1.05;

        let spin_y = time * (0.85 + (i % 7) as f32 * 0.16) + base_angle;
        let spin_x = time * 0.65 + (i % 11) as f32 * 0.28;
        let (sy, cy) = spin_y.sin_cos();
        let (sx, cx) = spin_x.sin_cos();

        let scale = 0.24 + (i % 9) as f32 * 0.042;

        // Direct composed Ry(spin_y) * Rx(spin_x) * S(scale) + T(x, y, z) — avoids quaternion conversion overhead!
        let m16 = s * 16;
        let m = &mut world.world_matrices[m16..m16 + 16];
        // Column 0
        m[0] = cy * scale;
        m[1] = 0.0;
        m[2] = -sy * scale;
        m[3] = 0.0;
        // Column 1
        m[4] = sy * sx * scale;
        m[5] = cx * scale;
        m[6] = cy * sx * scale;
        m[7] = 0.0;
        // Column 2
        m[8] = sy * cx * scale;
        m[9] = -sx * scale;
        m[10] = cy * cx * scale;
        m[11] = 0.0;
        // Column 3 (Translation)
        m[12] = x;
        m[13] = y;
        m[14] = z;
        m[15] = 1.0;

        let p4 = s * 4;
        world.positions[p4] = x;
        world.positions[p4 + 1] = y;
        world.positions[p4 + 2] = z;

        let local_r = world.local_bounds[p4 + 3];
        world.world_bounds[p4] = x;
        world.world_bounds[p4 + 1] = y;
        world.world_bounds[p4 + 2] = z;
        world.world_bounds[p4 + 3] = local_r * scale;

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
        let y = (dist * 0.35 - time * 2.4).sin() * 1.8;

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
