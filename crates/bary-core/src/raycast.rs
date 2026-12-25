//! Fast spatial raycasting directly over SoA world bounding spheres.

use crate::handle::EntityId;
use crate::math::{BoundingSphere, Ray, Vec3};
use crate::world::{World, FLAG_ALIVE, FLAG_VISIBLE};

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct RaycastHit {
    pub entity: EntityId,
    pub distance: f32,
    pub point: Vec3,
}

pub fn raycast_nearest(world: &World, ray: Ray) -> Option<RaycastHit> {
    let dir = ray.direction.normalize();
    if dir.length_sq() < 1e-8 {
        return None;
    }
    let norm_ray = Ray { origin: ray.origin, direction: dir };

    let mut best_t = f32::INFINITY;
    let mut best_entity = EntityId::NONE;
    let max_s = world.max_slot as usize;
    let mask = FLAG_ALIVE | FLAG_VISIBLE;

    for s in 0..max_s {
        let p4 = s * 4;
        if (world.instance_meta[p4 + 2] & mask) != mask {
            continue;
        }
        let radius = world.world_bounds[p4 + 3];
        if radius <= 0.0 {
            continue;
        }
        let sphere = BoundingSphere {
            center: Vec3::new(
                world.world_bounds[p4],
                world.world_bounds[p4 + 1],
                world.world_bounds[p4 + 2],
            ),
            radius,
        };
        if let Some(t) = norm_ray.intersect_sphere(sphere) {
            if t < best_t {
                best_t = t;
                best_entity = EntityId::new(s as u32, world.generations[s]);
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
    }
}
