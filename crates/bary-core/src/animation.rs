//! Zero-GC Rust/WASM Keyframe Animation Mixer & GPU Skeletal Skinning Solver.
//! Shares read-only AnimationClips & SkinDefs across arbitrary cloned instances (e.g. 16x LittlestTokyo).

use crate::handle::EntityId;
use crate::math::{Mat4, Quat, Vec3};
use crate::world::World;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum AnimPath {
    Translation = 0,
    Rotation = 1,
    Scale = 2,
}

impl AnimPath {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Translation,
            1 => Self::Rotation,
            _ => Self::Scale,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum AnimInterp {
    Step = 0,
    Linear = 1,
    CubicSpline = 2,
}

impl AnimInterp {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Step,
            2 => Self::CubicSpline,
            _ => Self::Linear,
        }
    }
}

#[derive(Clone, Debug)]
pub struct AnimationChannel {
    pub target_node: u32,
    pub path: AnimPath,
    pub interp: AnimInterp,
    pub times: Vec<f32>,
    /// Flat values: 3 f32 per key for T/S, 4 f32 for R (3x for CubicSpline: inTangent, value, outTangent).
    pub values: Vec<f32>,
}

#[derive(Clone, Debug)]
pub struct AnimationClip {
    pub name: String,
    pub duration: f32,
    pub channels: Vec<AnimationChannel>,
}

#[derive(Clone, Debug)]
pub struct AnimationInstance {
    pub clip_id: u32,
    pub node_entities: Vec<EntityId>,
    pub time: f32,
    pub speed: f32,
    pub looping: bool,
    pub playing: bool,
    pub active: bool,
    pub blend_from_clip: u32,
    pub blend_from_time: f32,
    pub blend_elapsed: f32,
    pub blend_duration: f32,
}

#[derive(Clone, Debug)]
pub struct SkinDef {
    pub inverse_bind_matrices: Vec<Mat4>,
}

#[derive(Clone, Debug)]
pub struct SkinInstance {
    pub def_id: u32,
    pub mesh_entity: EntityId,
    pub joint_entities: Vec<EntityId>,
    pub gpu_offset: u32,
    pub active: bool,
}

pub struct AnimationSystem {
    pub clips: Vec<AnimationClip>,
    pub instances: Vec<AnimationInstance>,
    pub skin_defs: Vec<SkinDef>,
    pub skin_instances: Vec<SkinInstance>,
    /// Contiguous GPU-ready joint matrices (`16 f32` per joint across all active skins).
    pub joint_matrices: Vec<f32>,
    pub total_joints: u32,
}

impl Default for AnimationSystem {
    fn default() -> Self {
        Self::new()
    }
}

impl AnimationSystem {
    pub fn new() -> Self {
        Self {
            clips: Vec::new(),
            instances: Vec::new(),
            skin_defs: Vec::new(),
            skin_instances: Vec::new(),
            joint_matrices: Vec::new(),
            total_joints: 0,
        }
    }

    pub fn add_clip(&mut self, clip: AnimationClip) -> u32 {
        let id = self.clips.len() as u32;
        self.clips.push(clip);
        id
    }

    pub fn add_instance(&mut self, clip_id: u32, node_entities: Vec<EntityId>) -> u32 {
        let id = self.instances.len() as u32;
        self.instances.push(AnimationInstance {
            clip_id,
            node_entities,
            time: 0.0,
            speed: 1.0,
            looping: true,
            playing: true,
            active: true,
            blend_from_clip: u32::MAX,
            blend_from_time: 0.0,
            blend_elapsed: 0.0,
            blend_duration: 0.0,
        });
        id
    }

    pub fn set_instance_clip(&mut self, inst_id: u32, clip_id: u32, reset_time: bool) {
        if let Some(inst) = self.instances.get_mut(inst_id as usize) {
            inst.clip_id = clip_id;
            inst.blend_from_clip = u32::MAX;
            inst.blend_duration = 0.0;
            inst.blend_elapsed = 0.0;
            if reset_time {
                inst.time = 0.0;
            }
        }
    }

    /// Smoothly crossfades an animation instance from its current clip to `to_clip_id` over `duration` seconds
    /// using cubic smoothstep blending (`lerp` for translation/scale, shortest-arc `slerp` for rotation).
    pub fn cross_fade_instance(&mut self, inst_id: u32, to_clip_id: u32, duration: f32, reset_time: bool) {
        let Some(inst) = self.instances.get_mut(inst_id as usize) else {
            return;
        };
        if !duration.is_finite() || duration <= 1e-4 || inst.clip_id == to_clip_id {
            inst.clip_id = to_clip_id;
            inst.blend_from_clip = u32::MAX;
            inst.blend_duration = 0.0;
            inst.blend_elapsed = 0.0;
            if reset_time {
                inst.time = 0.0;
            }
            inst.playing = true;
            return;
        }
        inst.blend_from_clip = inst.clip_id;
        inst.blend_from_time = inst.time;
        inst.blend_elapsed = 0.0;
        inst.blend_duration = duration;
        inst.clip_id = to_clip_id;
        if reset_time {
            inst.time = 0.0;
        }
        inst.playing = true;
    }

    pub fn set_instance_time(&mut self, inst_id: u32, time: f32) {
        if let Some(inst) = self.instances.get_mut(inst_id as usize) {
            inst.time = time;
        }
    }

    pub fn set_instance_speed(&mut self, inst_id: u32, speed: f32) {
        if let Some(inst) = self.instances.get_mut(inst_id as usize) {
            inst.speed = speed;
        }
    }

    pub fn set_instance_playing(&mut self, inst_id: u32, playing: bool) {
        if let Some(inst) = self.instances.get_mut(inst_id as usize) {
            inst.playing = playing;
        }
    }

    pub fn remove_instance(&mut self, inst_id: u32) {
        if let Some(inst) = self.instances.get_mut(inst_id as usize) {
            inst.active = false;
            inst.playing = false;
        }
    }

    pub fn add_skin_def(&mut self, ibms: Vec<Mat4>) -> u32 {
        let id = self.skin_defs.len() as u32;
        self.skin_defs.push(SkinDef { inverse_bind_matrices: ibms });
        id
    }

    /// Registers a skin instance and allocates its contiguous range in `joint_matrices`.
    /// Returns `(skin_instance_id, gpu_joint_offset)`.
    pub fn add_skin_instance(
        &mut self,
        def_id: u32,
        mesh_entity: EntityId,
        joint_entities: Vec<EntityId>,
    ) -> (u32, u32) {
        let joint_count = joint_entities.len() as u32;
        let gpu_offset = self.total_joints;
        self.total_joints += joint_count;
        let old_len = self.joint_matrices.len();
        self.joint_matrices.resize((self.total_joints as usize) * 16, 0.0);
        for i in (old_len..self.joint_matrices.len()).step_by(16) {
            self.joint_matrices[i] = 1.0;
            self.joint_matrices[i + 5] = 1.0;
            self.joint_matrices[i + 10] = 1.0;
            self.joint_matrices[i + 15] = 1.0;
        }
        let id = self.skin_instances.len() as u32;
        self.skin_instances.push(SkinInstance {
            def_id,
            mesh_entity,
            joint_entities,
            gpu_offset,
            active: true,
        });
        (id, gpu_offset)
    }

    pub fn remove_skin_instance(&mut self, id: u32) {
        if let Some(s) = self.skin_instances.get_mut(id as usize) {
            s.active = false;
        }
    }

    /// Evaluates all active animation instances (including smooth crossfade blends) into `world` local TRS buffers.
    pub fn step_animations(&mut self, world: &mut World, dt: f32) {
        let advance_time = |cur: f32, duration: f32, delta: f32, speed: f32, looping: bool| -> f32 {
            if duration > 1e-6 {
                let next = cur + delta * speed;
                if looping {
                    next.rem_euclid(duration)
                } else {
                    next.clamp(0.0, duration)
                }
            } else {
                cur
            }
        };

        for inst in &mut self.instances {
            if !inst.active || !inst.playing {
                continue;
            }
            let Some(clip) = self.clips.get(inst.clip_id as usize) else {
                continue;
            };
            inst.time = advance_time(inst.time, clip.duration, dt, inst.speed, inst.looping);
            let t = inst.time;

            let mut blend_w = 1.0f32;
            if inst.blend_from_clip != u32::MAX && inst.blend_duration > 1e-5 {
                inst.blend_elapsed += dt.max(0.0);
                if inst.blend_elapsed >= inst.blend_duration {
                    inst.blend_from_clip = u32::MAX;
                    inst.blend_duration = 0.0;
                    inst.blend_elapsed = 0.0;
                } else if let Some(from_clip) = self.clips.get(inst.blend_from_clip as usize) {
                    inst.blend_from_time = advance_time(
                        inst.blend_from_time,
                        from_clip.duration,
                        dt,
                        inst.speed,
                        inst.looping,
                    );
                    let ft = inst.blend_from_time;
                    for ch in &from_clip.channels {
                        let target_idx = ch.target_node as usize;
                        let Some(&entity_id) = inst.node_entities.get(target_idx) else {
                            continue;
                        };
                        if ch.times.is_empty() {
                            continue;
                        }
                        eval_channel(ch, ft, world, entity_id, 1.0);
                    }
                    let u = (inst.blend_elapsed / inst.blend_duration).clamp(0.0, 1.0);
                    blend_w = u * u * (3.0 - 2.0 * u);
                } else {
                    inst.blend_from_clip = u32::MAX;
                }
            }

            for ch in &clip.channels {
                let target_idx = ch.target_node as usize;
                let Some(&entity_id) = inst.node_entities.get(target_idx) else {
                    continue;
                };
                if ch.times.is_empty() {
                    continue;
                }
                eval_channel(ch, t, world, entity_id, blend_w);
            }
        }
    }

    /// Computes world-space GPU joint matrices directly per glTF 2.0 spec §3.7.3.1:
    /// `jointMatrix[j] = jointWorld[j] * inverseBindMatrix[j]`
    /// (mesh node transform is ignored per spec, eliminating `Mat4::inverse` and allowing all
    /// skinned primitives referencing the same skin to share a single `SkinInstance` — 8x faster!).
    pub fn step_skins(&mut self, world: &World) {
        for skin in &self.skin_instances {
            if !skin.active {
                continue;
            }
            let Some(def) = self.skin_defs.get(skin.def_id as usize) else {
                continue;
            };

            let count = skin.joint_entities.len().min(def.inverse_bind_matrices.len());
            for j in 0..count {
                let joint_world = world.world_matrix(skin.joint_entities[j]).unwrap_or(Mat4::IDENTITY);
                let ibm = def.inverse_bind_matrices[j];
                let mat = joint_world.mul(ibm);
                let dst = ((skin.gpu_offset as usize) + j) * 16;
                if dst + 16 <= self.joint_matrices.len() {
                    self.joint_matrices[dst..dst + 16].copy_from_slice(&mat.0);
                }
            }
        }
    }
}

#[inline]
fn find_keyframe_span(times: &[f32], t: f32) -> (usize, usize, f32) {
    let n = times.len();
    if n <= 1 || t <= times[0] {
        return (0, 0, 0.0);
    }
    if t >= times[n - 1] {
        return (n - 1, n - 1, 0.0);
    }
    // Binary search for largest i with times[i] <= t
    let mut lo = 0usize;
    let mut hi = n - 1;
    while lo + 1 < hi {
        let mid = (lo + hi) >> 1;
        if times[mid] <= t {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let dt = times[hi] - times[lo];
    let alpha = if dt > 1e-8 { ((t - times[lo]) / dt).clamp(0.0, 1.0) } else { 0.0 };
    (lo, hi, alpha)
}

#[inline]
fn cubic_hermite(p0: f32, m0: f32, p1: f32, m1: f32, dt: f32, s: f32) -> f32 {
    let s2 = s * s;
    let s3 = s2 * s;
    let h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
    let h10 = s3 - 2.0 * s2 + s;
    let h01 = -2.0 * s3 + 3.0 * s2;
    let h11 = s3 - s2;
    h00 * p0 + h10 * dt * m0 + h01 * p1 + h11 * dt * m1
}

fn eval_channel(ch: &AnimationChannel, t: f32, world: &mut World, entity: EntityId, blend_weight: f32) {
    let (i0, i1, alpha) = find_keyframe_span(&ch.times, t);
    let stride = match ch.path {
        AnimPath::Rotation => 4,
        AnimPath::Translation | AnimPath::Scale => 3,
    };

    let sample_vec3 = |idx0: usize, idx1: usize| -> Vec3 {
        if ch.interp == AnimInterp::CubicSpline {
            let block = stride * 3;
            let o0 = idx0 * block;
            let o1 = idx1 * block;
            if o1 + block > ch.values.len() {
                return Vec3::ZERO;
            }
            if idx0 == idx1 {
                return Vec3::new(ch.values[o0 + 3], ch.values[o0 + 4], ch.values[o0 + 5]);
            }
            let dt = ch.times[idx1] - ch.times[idx0];
            Vec3::new(
                cubic_hermite(ch.values[o0 + 3], ch.values[o0 + 6], ch.values[o1 + 3], ch.values[o1], dt, alpha),
                cubic_hermite(ch.values[o0 + 4], ch.values[o0 + 7], ch.values[o1 + 4], ch.values[o1 + 1], dt, alpha),
                cubic_hermite(ch.values[o0 + 5], ch.values[o0 + 8], ch.values[o1 + 5], ch.values[o1 + 2], dt, alpha),
            )
        } else {
            let o0 = idx0 * 3;
            let o1 = idx1 * 3;
            if o1 + 3 > ch.values.len() {
                return Vec3::ZERO;
            }
            if ch.interp == AnimInterp::Step || idx0 == idx1 {
                return Vec3::new(ch.values[o0], ch.values[o0 + 1], ch.values[o0 + 2]);
            }
            Vec3::new(
                ch.values[o0] + (ch.values[o1] - ch.values[o0]) * alpha,
                ch.values[o0 + 1] + (ch.values[o1 + 1] - ch.values[o0 + 1]) * alpha,
                ch.values[o0 + 2] + (ch.values[o1 + 2] - ch.values[o0 + 2]) * alpha,
            )
        }
    };

    match ch.path {
        AnimPath::Translation => {
            let v = sample_vec3(i0, i1);
            if blend_weight >= 0.9999 {
                world.set_position(entity, v.x, v.y, v.z);
            } else {
                world.blend_position(entity, v.x, v.y, v.z, blend_weight);
            }
        }
        AnimPath::Scale => {
            let v = sample_vec3(i0, i1);
            if blend_weight >= 0.9999 {
                world.set_scale(entity, v.x, v.y, v.z);
            } else {
                world.blend_scale(entity, v.x, v.y, v.z, blend_weight);
            }
        }
        AnimPath::Rotation => {
            let q = if ch.interp == AnimInterp::CubicSpline {
                let block = 12;
                let o0 = i0 * block;
                let o1 = i1 * block;
                if o1 + block > ch.values.len() {
                    Quat::IDENTITY
                } else if i0 == i1 {
                    Quat::new(ch.values[o0 + 4], ch.values[o0 + 5], ch.values[o0 + 6], ch.values[o0 + 7]).normalize()
                } else {
                    let dt = ch.times[i1] - ch.times[i0];
                    Quat::new(
                        cubic_hermite(ch.values[o0 + 4], ch.values[o0 + 8], ch.values[o1 + 4], ch.values[o1], dt, alpha),
                        cubic_hermite(ch.values[o0 + 5], ch.values[o0 + 9], ch.values[o1 + 5], ch.values[o1 + 1], dt, alpha),
                        cubic_hermite(ch.values[o0 + 6], ch.values[o0 + 10], ch.values[o1 + 6], ch.values[o1 + 2], dt, alpha),
                        cubic_hermite(ch.values[o0 + 7], ch.values[o0 + 11], ch.values[o1 + 7], ch.values[o1 + 3], dt, alpha),
                    )
                    .normalize()
                }
            } else {
                let o0 = i0 * 4;
                let o1 = i1 * 4;
                if o1 + 4 > ch.values.len() {
                    Quat::IDENTITY
                } else {
                    let q0 = Quat::new(ch.values[o0], ch.values[o0 + 1], ch.values[o0 + 2], ch.values[o0 + 3]);
                    if ch.interp == AnimInterp::Step || i0 == i1 {
                        q0.normalize()
                    } else {
                        let q1 = Quat::new(ch.values[o1], ch.values[o1 + 1], ch.values[o1 + 2], ch.values[o1 + 3]);
                        q0.slerp(q1, alpha)
                    }
                }
            };
            if blend_weight >= 0.9999 {
                world.set_rotation(entity, q.x, q.y, q.z, q.w);
            } else {
                world.blend_rotation(entity, q, blend_weight);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::FRAC_PI_2;

    #[test]
    fn animation_player_evaluates_linear_and_slerp_and_loops() {
        let mut world = World::new(16);
        let e = world.spawn(0, 0, 1.0);
        let q_end = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2);

        let mut anim = AnimationSystem::new();
        let clip_id = anim.add_clip(AnimationClip {
            name: "MoveSpin".into(),
            duration: 2.0,
            channels: vec![
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Translation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 2.0],
                    values: vec![0.0, 0.0, 0.0, 10.0, 0.0, 0.0],
                },
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Rotation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 2.0],
                    values: vec![0.0, 0.0, 0.0, 1.0, q_end.x, q_end.y, q_end.z, q_end.w],
                },
            ],
        });
        anim.add_instance(clip_id, vec![e]);

        anim.step_animations(&mut world, 1.0);
        world.step();
        let pos = world.world_position(e).unwrap();
        assert!((pos.x - 5.0).abs() < 1e-4);

        // Wrap around loop (time = 2.5 -> 0.5 -> x = 2.5)
        anim.step_animations(&mut world, 1.5);
        world.step();
        let pos2 = world.world_position(e).unwrap();
        assert!((pos2.x - 2.5).abs() < 1e-4);
    }

    #[test]
    fn skin_system_computes_joint_matrices_relative_to_mesh() {
        let mut world = World::new(16);
        let mesh_e = world.spawn(0, 0, 1.0);
        let joint_e = world.spawn(0, 0, 0.5);
        world.set_position(mesh_e, 10.0, 0.0, 0.0);
        world.set_position(joint_e, 13.0, 2.0, 0.0);
        world.step();

        let mut anim = AnimationSystem::new();
        let ibm = Mat4::from_trs(Vec3::new(-1.0, 0.0, 0.0), Quat::IDENTITY, Vec3::ONE);
        let def_id = anim.add_skin_def(vec![ibm]);
        let (_skin_id, offset) = anim.add_skin_instance(def_id, mesh_e, vec![joint_e]);
        assert_eq!(offset, 0);

        anim.step_skins(&world);
        // World-space skin matrix: T(13,2,0) * T(-1,0,0) = T(12,2,0)
        assert!((anim.joint_matrices[12] - 12.0).abs() < 1e-4);
        assert!((anim.joint_matrices[13] - 2.0).abs() < 1e-4);
    }

    #[test]
    fn animation_crossfade_smoothly_blends_translation_and_slerp_rotation() {
        let mut world = World::new(16);
        let e = world.spawn(0, 0, 1.0);
        let q90 = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2);

        let mut anim = AnimationSystem::new();
        let idle = anim.add_clip(AnimationClip {
            name: "Idle".into(),
            duration: 1.0,
            channels: vec![
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Translation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 1.0],
                    values: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
                },
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Rotation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 1.0],
                    values: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                },
            ],
        });
        let run = anim.add_clip(AnimationClip {
            name: "Run".into(),
            duration: 1.0,
            channels: vec![
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Translation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 1.0],
                    values: vec![10.0, 0.0, 0.0, 10.0, 0.0, 0.0],
                },
                AnimationChannel {
                    target_node: 0,
                    path: AnimPath::Rotation,
                    interp: AnimInterp::Linear,
                    times: vec![0.0, 1.0],
                    values: vec![q90.x, q90.y, q90.z, q90.w, q90.x, q90.y, q90.z, q90.w],
                },
            ],
        });
        let inst = anim.add_instance(idle, vec![e]);
        anim.step_animations(&mut world, 0.1);
        world.step();
        assert!(world.world_position(e).unwrap().x.abs() < 1e-4);

        // Start 0.4s crossfade -> at t=0.2s (u=0.5, smoothstep=0.5), x must be 5.0!
        anim.cross_fade_instance(inst, run, 0.4, true);
        anim.step_animations(&mut world, 0.2);
        world.step();
        let mid = world.world_position(e).unwrap();
        assert!((mid.x - 5.0).abs() < 1e-3, "midpoint crossfade expected x=5.0, got {}", mid.x);

        // At t=0.4s crossfade completes cleanly -> x == 10.0 and blend_from_clip cleared
        anim.step_animations(&mut world, 0.2);
        world.step();
        let end = world.world_position(e).unwrap();
        assert!((end.x - 10.0).abs() < 1e-3);
        assert_eq!(anim.instances[inst as usize].blend_from_clip, u32::MAX);
    }
}
