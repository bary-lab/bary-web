//! High-performance 3D linear algebra primitives aligned for GPU upload (column-major WebGPU NDC [0, 1]).

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Quat {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub w: f32,
}

/// Column-major 4x4 matrix matching WGSL `mat4x4<f32>`.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Mat4(pub [f32; 16]);

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct BoundingSphere {
    pub center: Vec3,
    pub radius: f32,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Ray {
    pub origin: Vec3,
    pub direction: Vec3,
}

/// Six frustum planes `[nx, ny, nz, d]` with inward-pointing unit normals.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Frustum {
    pub planes: [[f32; 4]; 6],
}

impl Vec3 {
    pub const ZERO: Self = Self { x: 0.0, y: 0.0, z: 0.0 };
    pub const ONE: Self = Self { x: 1.0, y: 1.0, z: 1.0 };

    #[inline]
    pub const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    #[inline]
    #[allow(clippy::should_implement_trait)]
    pub fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }

    #[inline]
    #[allow(clippy::should_implement_trait)]
    pub fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }

    #[inline]
    pub fn scale(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }

    #[inline]
    pub fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }

    #[inline]
    pub fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }

    #[inline]
    pub fn length_sq(self) -> f32 {
        self.dot(self)
    }

    #[inline]
    pub fn length(self) -> f32 {
        self.length_sq().sqrt()
    }

    #[inline]
    pub fn normalize(self) -> Self {
        let len = self.length();
        if len > 1e-8 {
            self.scale(1.0 / len)
        } else {
            Self::ZERO
        }
    }
}

impl Quat {
    pub const IDENTITY: Self = Self { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };

    #[inline]
    pub const fn new(x: f32, y: f32, z: f32, w: f32) -> Self {
        Self { x, y, z, w }
    }

    #[inline]
    pub fn from_axis_angle(axis: Vec3, angle: f32) -> Self {
        let a = axis.normalize();
        let (s, c) = (angle * 0.5).sin_cos();
        Self::new(a.x * s, a.y * s, a.z * s, c)
    }

    #[inline]
    pub fn from_euler_yxz(yaw: f32, pitch: f32, roll: f32) -> Self {
        let (sy, cy) = (yaw * 0.5).sin_cos();
        let (sp, cp) = (pitch * 0.5).sin_cos();
        let (sr, cr) = (roll * 0.5).sin_cos();
        Self::new(
            cy * sp * cr + sy * cp * sr,
            sy * cp * cr - cy * sp * sr,
            cy * cp * sr - sy * sp * cr,
            cy * cp * cr + sy * sp * sr,
        )
    }

    #[inline]
    pub fn normalize(self) -> Self {
        let len = (self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w).sqrt();
        if len > 1e-8 {
            let inv = 1.0 / len;
            Self::new(self.x * inv, self.y * inv, self.z * inv, self.w * inv)
        } else {
            Self::IDENTITY
        }
    }

    #[inline]
    #[allow(clippy::should_implement_trait)]
    pub fn mul(self, o: Self) -> Self {
        Self::new(
            self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
            self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
        )
    }

    #[inline]
    pub fn rotate_vec3(self, v: Vec3) -> Vec3 {
        let u = Vec3::new(self.x, self.y, self.z);
        let t = u.cross(v).scale(2.0);
        v.add(t.scale(self.w)).add(u.cross(t))
    }

    #[inline]
    pub fn slerp(self, other: Self, t: f32) -> Self {
        let mut dot = self.x * other.x + self.y * other.y + self.z * other.z + self.w * other.w;
        let mut b = other;
        if dot < 0.0 {
            dot = -dot;
            b = Self::new(-b.x, -b.y, -b.z, -b.w);
        }
        if dot > 0.9995 {
            return Self::new(
                self.x + (b.x - self.x) * t,
                self.y + (b.y - self.y) * t,
                self.z + (b.z - self.z) * t,
                self.w + (b.w - self.w) * t,
            )
            .normalize();
        }
        let theta_0 = dot.clamp(-1.0, 1.0).acos();
        let theta = theta_0 * t;
        let sin_theta = theta.sin();
        let sin_theta_0 = theta_0.sin();
        let s0 = theta.cos() - dot * sin_theta / sin_theta_0;
        let s1 = sin_theta / sin_theta_0;
        Self::new(
            self.x * s0 + b.x * s1,
            self.y * s0 + b.y * s1,
            self.z * s0 + b.z * s1,
            self.w * s0 + b.w * s1,
        )
        .normalize()
    }

    /// Extract unit quaternion from orthonormal 3x3 rotation columns (c0, c1, c2).
    #[inline]
    pub fn from_rotation_columns(c0: Vec3, c1: Vec3, c2: Vec3) -> Self {
        let trace = c0.x + c1.y + c2.z;
        let q = if trace > 0.0 {
            let s = (trace + 1.0).sqrt() * 2.0;
            Self::new((c1.z - c2.y) / s, (c2.x - c0.z) / s, (c0.y - c1.x) / s, 0.25 * s)
        } else if c0.x > c1.y && c0.x > c2.z {
            let s = (1.0 + c0.x - c1.y - c2.z).sqrt() * 2.0;
            Self::new(0.25 * s, (c1.x + c0.y) / s, (c2.x + c0.z) / s, (c1.z - c2.y) / s)
        } else if c1.y > c2.z {
            let s = (1.0 + c1.y - c0.x - c2.z).sqrt() * 2.0;
            Self::new((c1.x + c0.y) / s, 0.25 * s, (c2.y + c1.z) / s, (c2.x - c0.z) / s)
        } else {
            let s = (1.0 + c2.z - c0.x - c1.y).sqrt() * 2.0;
            Self::new((c2.x + c0.z) / s, (c2.y + c1.z) / s, 0.25 * s, (c0.y - c1.x) / s)
        };
        q.normalize()
    }
}

impl Mat4 {
    pub const IDENTITY: Self = Self([
        1.0, 0.0, 0.0, 0.0,
        0.0, 1.0, 0.0, 0.0,
        0.0, 0.0, 1.0, 0.0,
        0.0, 0.0, 0.0, 1.0,
    ]);

    #[inline]
    pub fn from_trs(pos: Vec3, rot: Quat, scale: Vec3) -> Self {
        let x2 = rot.x + rot.x;
        let y2 = rot.y + rot.y;
        let z2 = rot.z + rot.z;

        let xx = rot.x * x2;
        let xy = rot.x * y2;
        let xz = rot.x * z2;
        let yy = rot.y * y2;
        let yz = rot.y * z2;
        let zz = rot.z * z2;
        let wx = rot.w * x2;
        let wy = rot.w * y2;
        let wz = rot.w * z2;

        let sx = scale.x;
        let sy = scale.y;
        let sz = scale.z;

        Self([
            (1.0 - (yy + zz)) * sx,
            (xy + wz) * sx,
            (xz - wy) * sx,
            0.0,
            (xy - wz) * sy,
            (1.0 - (xx + zz)) * sy,
            (yz + wx) * sy,
            0.0,
            (xz + wy) * sz,
            (yz - wx) * sz,
            (1.0 - (xx + yy)) * sz,
            0.0,
            pos.x,
            pos.y,
            pos.z,
            1.0,
        ])
    }

    /// Decomposes an affine TRS column-major matrix into (translation, rotation, scale).
    pub fn decompose_trs(self) -> (Vec3, Quat, Vec3) {
        let m = self.0;
        let pos = Vec3::new(m[12], m[13], m[14]);
        let c0 = Vec3::new(m[0], m[1], m[2]);
        let c1 = Vec3::new(m[4], m[5], m[6]);
        let c2 = Vec3::new(m[8], m[9], m[10]);

        let mut sx = c0.length();
        let sy = c1.length();
        let sz = c2.length();

        // Check handedness (negative determinant flips X scale)
        if c0.cross(c1).dot(c2) < 0.0 {
            sx = -sx;
        }

        let r0 = if sx.abs() > 1e-8 { c0.scale(1.0 / sx) } else { Vec3::new(1.0, 0.0, 0.0) };
        let r1 = if sy.abs() > 1e-8 { c1.scale(1.0 / sy) } else { Vec3::new(0.0, 1.0, 0.0) };
        let r2 = if sz.abs() > 1e-8 { c2.scale(1.0 / sz) } else { Vec3::new(0.0, 0.0, 1.0) };

        let rot = Quat::from_rotation_columns(r0, r1, r2);
        (pos, rot, Vec3::new(sx, sy, sz))
    }

    #[inline]
    #[allow(clippy::should_implement_trait)]
    pub fn mul(self, rhs: Self) -> Self {
        let a = &self.0;
        let b = &rhs.0;
        let mut out = [0.0f32; 16];
        let mut col = 0;
        while col < 4 {
            let b0 = b[col * 4];
            let b1 = b[col * 4 + 1];
            let b2 = b[col * 4 + 2];
            let b3 = b[col * 4 + 3];
            out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
            out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
            out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
            out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
            col += 1;
        }
        Self(out)
    }

    #[inline]
    pub fn transform_point(self, p: Vec3) -> Vec3 {
        let m = &self.0;
        Vec3::new(
            m[0] * p.x + m[4] * p.y + m[8]  * p.z + m[12],
            m[1] * p.x + m[5] * p.y + m[9]  * p.z + m[13],
            m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
        )
    }

    #[inline]
    pub fn max_scale_factor(self) -> f32 {
        let m = &self.0;
        let sx2 = m[0] * m[0] + m[1] * m[1] + m[2] * m[2];
        let sy2 = m[4] * m[4] + m[5] * m[5] + m[6] * m[6];
        let sz2 = m[8] * m[8] + m[9] * m[9] + m[10] * m[10];
        sx2.max(sy2).max(sz2).sqrt()
    }

    /// Exact determinant of the upper-left 3x3 linear transform submatrix.
    /// Negative values indicate an odd number of mirror reflections (reversed triangle winding).
    #[inline]
    pub fn determinant3x3(self) -> f32 {
        let m = &self.0;
        let c0 = Vec3::new(m[0], m[1], m[2]);
        let c1 = Vec3::new(m[4], m[5], m[6]);
        let c2 = Vec3::new(m[8], m[9], m[10]);
        c0.cross(c1).dot(c2)
    }

    /// Exact inverse-transpose of the upper-left 3x3 submatrix (column-major 9 floats).
    /// Preserves exact outward normal orientation under non-uniform scale, shear, and negative scale.
    /// Falls back to identity if the 3x3 submatrix is singular.
    #[inline]
    pub fn normal_matrix3x3(self) -> [f32; 9] {
        let m = &self.0;
        let c0 = Vec3::new(m[0], m[1], m[2]);
        let c1 = Vec3::new(m[4], m[5], m[6]);
        let c2 = Vec3::new(m[8], m[9], m[10]);
        let adj0 = c1.cross(c2);
        let adj1 = c2.cross(c0);
        let adj2 = c0.cross(c1);
        let det = c0.dot(adj0);
        if !det.is_finite() || det.abs() < 1e-12 {
            return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        }
        let inv = 1.0 / det;
        [
            adj0.x * inv, adj0.y * inv, adj0.z * inv,
            adj1.x * inv, adj1.y * inv, adj1.z * inv,
            adj2.x * inv, adj2.y * inv, adj2.z * inv,
        ]
    }

    /// Transforms a unit surface normal using the exact inverse-transpose 3x3 matrix.
    #[inline]
    pub fn transform_normal(self, n: Vec3) -> Vec3 {
        let nm = self.normal_matrix3x3();
        let out = Vec3::new(
            nm[0] * n.x + nm[3] * n.y + nm[6] * n.z,
            nm[1] * n.x + nm[4] * n.y + nm[7] * n.z,
            nm[2] * n.x + nm[5] * n.y + nm[8] * n.z,
        );
        if out.length_sq() > 1e-12 && out.x.is_finite() && out.y.is_finite() && out.z.is_finite() {
            out.normalize()
        } else {
            Vec3::new(0.0, 1.0, 0.0)
        }
    }

    /// General 4x4 matrix inverse (returns `None` if singular).
    pub fn inverse(self) -> Option<Self> {
        let m = &self.0;
        let a00 = m[0]; let a01 = m[1]; let a02 = m[2]; let a03 = m[3];
        let a10 = m[4]; let a11 = m[5]; let a12 = m[6]; let a13 = m[7];
        let a20 = m[8]; let a21 = m[9]; let a22 = m[10]; let a23 = m[11];
        let a30 = m[12]; let a31 = m[13]; let a32 = m[14]; let a33 = m[15];

        let b00 = a00 * a11 - a01 * a10;
        let b01 = a00 * a12 - a02 * a10;
        let b02 = a00 * a13 - a03 * a10;
        let b03 = a01 * a12 - a02 * a11;
        let b04 = a01 * a13 - a03 * a11;
        let b05 = a02 * a13 - a03 * a12;
        let b06 = a20 * a31 - a21 * a30;
        let b07 = a20 * a32 - a22 * a30;
        let b08 = a20 * a33 - a23 * a30;
        let b09 = a21 * a32 - a22 * a31;
        let b10 = a21 * a33 - a23 * a31;
        let b11 = a22 * a33 - a23 * a32;

        let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
        if det.abs() < 1e-12 {
            return None;
        }
        let inv = 1.0 / det;
        Some(Self([
            (a11 * b11 - a12 * b10 + a13 * b09) * inv,
            (a02 * b10 - a01 * b11 - a03 * b09) * inv,
            (a31 * b05 - a32 * b04 + a33 * b03) * inv,
            (a22 * b04 - a21 * b05 - a23 * b03) * inv,
            (a12 * b08 - a10 * b11 - a13 * b07) * inv,
            (a00 * b11 - a02 * b08 + a03 * b07) * inv,
            (a32 * b02 - a30 * b05 - a33 * b01) * inv,
            (a20 * b05 - a22 * b02 + a23 * b01) * inv,
            (a10 * b10 - a11 * b08 + a13 * b06) * inv,
            (a01 * b08 - a00 * b10 - a03 * b06) * inv,
            (a30 * b04 - a31 * b02 + a33 * b00) * inv,
            (a21 * b02 - a20 * b04 - a23 * b00) * inv,
            (a11 * b07 - a10 * b09 - a12 * b06) * inv,
            (a00 * b09 - a01 * b07 + a02 * b06) * inv,
            (a31 * b01 - a30 * b03 - a32 * b00) * inv,
            (a20 * b03 - a21 * b01 + a22 * b00) * inv,
        ]))
    }

    /// Right-handed perspective projection mapping depth into WebGPU NDC [0, 1].
    pub fn perspective_webgpu(fov_y_rad: f32, aspect: f32, near: f32, far: f32) -> Self {
        let f = 1.0 / (fov_y_rad * 0.5).tan();
        let inv_nf = 1.0 / (near - far);
        Self([
            f / aspect, 0.0, 0.0, 0.0,
            0.0, f, 0.0, 0.0,
            0.0, 0.0, far * inv_nf, -1.0,
            0.0, 0.0, far * near * inv_nf, 0.0,
        ])
    }

    /// Right-handed view matrix looking from `eye` toward `target`.
    pub fn look_at_rh(eye: Vec3, target: Vec3, up: Vec3) -> Self {
        let f = target.sub(eye).normalize();
        let s = f.cross(up).normalize();
        let u = s.cross(f);
        Self([
            s.x, u.x, -f.x, 0.0,
            s.y, u.y, -f.y, 0.0,
            s.z, u.z, -f.z, 0.0,
            -s.dot(eye), -u.dot(eye), f.dot(eye), 1.0,
        ])
    }

    /// Right-handed orthographic projection mapping depth into WebGPU NDC [0, 1].
    pub fn orthographic_webgpu(left: f32, right: f32, bottom: f32, top: f32, near: f32, far: f32) -> Self {
        let rl = right - left;
        let tb = top - bottom;
        let fn_ = far - near;
        Self([
            2.0 / rl, 0.0, 0.0, 0.0,
            0.0, 2.0 / tb, 0.0, 0.0,
            0.0, 0.0, -1.0 / fn_, 0.0,
            -(right + left) / rl, -(top + bottom) / tb, -near / fn_, 1.0,
        ])
    }
}

impl Frustum {
    /// Extracts 6 normalized inward-facing frustum planes from a WebGPU (Z in [0, 1]) view-projection matrix.
    pub fn from_view_proj_webgpu(vp: Mat4) -> Self {
        let m = &vp.0;
        let row = |r: usize| -> [f32; 4] { [m[r], m[4 + r], m[8 + r], m[12 + r]] };
        let r0 = row(0);
        let r1 = row(1);
        let r2 = row(2);
        let r3 = row(3);

        let normalize_plane = |p: [f32; 4]| -> [f32; 4] {
            let len = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
            if len > 1e-8 {
                let inv = 1.0 / len;
                [p[0] * inv, p[1] * inv, p[2] * inv, p[3] * inv]
            } else {
                [0.0, 0.0, 0.0, 0.0]
            }
        };

        let add = |a: [f32; 4], b: [f32; 4]| [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
        let sub = |a: [f32; 4], b: [f32; 4]| [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]];

        Self {
            planes: [
                normalize_plane(add(r3, r0)), // Left
                normalize_plane(sub(r3, r0)), // Right
                normalize_plane(add(r3, r1)), // Bottom
                normalize_plane(sub(r3, r1)), // Top
                normalize_plane(r2),          // Near (WebGPU 0 <= z)
                normalize_plane(sub(r3, r2)), // Far  (WebGPU z <= w)
            ],
        }
    }

    #[inline]
    pub fn intersects_sphere(&self, sphere: BoundingSphere) -> bool {
        for p in &self.planes {
            let dist = p[0] * sphere.center.x + p[1] * sphere.center.y + p[2] * sphere.center.z + p[3];
            if dist < -sphere.radius {
                return false;
            }
        }
        true
    }
}

impl Ray {
    /// Returns the smallest positive hit distance `t >= 0` against `sphere`, or `None`.
    #[inline]
    pub fn intersect_sphere(&self, sphere: BoundingSphere) -> Option<f32> {
        let dir = self.direction.normalize();
        let oc = self.origin.sub(sphere.center);
        let b = oc.dot(dir);
        let c = oc.dot(oc) - sphere.radius * sphere.radius;
        let disc = b * b - c;
        if disc < 0.0 {
            return None;
        }
        let sqrt_d = disc.sqrt();
        let t0 = -b - sqrt_d;
        if t0 >= 0.0 {
            return Some(t0);
        }
        let t1 = -b + sqrt_d;
        if t1 >= 0.0 {
            return Some(t1);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::FRAC_PI_2;

    fn approx(a: f32, b: f32, eps: f32) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn vec3_ops_are_accurate() {
        let a = Vec3::new(1.0, 2.0, 3.0);
        let b = Vec3::new(4.0, -1.0, 2.0);
        assert_eq!(a.add(b), Vec3::new(5.0, 1.0, 5.0));
        assert_eq!(a.sub(b), Vec3::new(-3.0, 3.0, 1.0));
        assert!(approx(a.dot(b), 8.0, 1e-5));
        let c = Vec3::new(1.0, 0.0, 0.0).cross(Vec3::new(0.0, 1.0, 0.0));
        assert_eq!(c, Vec3::new(0.0, 0.0, 1.0));
        assert!(approx(Vec3::new(3.0, 4.0, 0.0).length(), 5.0, 1e-5));
    }

    #[test]
    fn quat_axis_angle_rotates_correctly() {
        let q = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2);
        let v = q.rotate_vec3(Vec3::new(1.0, 0.0, 0.0));
        assert!(approx(v.x, 0.0, 1e-5));
        assert!(approx(v.y, 0.0, 1e-5));
        assert!(approx(v.z, -1.0, 1e-5));
    }

    #[test]
    fn mat4_trs_and_multiply_compose_hierarchy() {
        let parent = Mat4::from_trs(
            Vec3::new(10.0, 0.0, 0.0),
            Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2),
            Vec3::new(2.0, 2.0, 2.0),
        );
        let child = Mat4::from_trs(Vec3::new(1.0, 0.0, 0.0), Quat::IDENTITY, Vec3::ONE);
        let world = parent.mul(child);
        let p = world.transform_point(Vec3::ZERO);
        assert!(approx(p.x, 10.0, 1e-4));
        assert!(approx(p.y, 0.0, 1e-4));
        assert!(approx(p.z, -2.0, 1e-4));
        assert!(approx(world.max_scale_factor(), 2.0, 1e-4));
    }

    #[test]
    fn mat4_decompose_trs_roundtrips() {
        let pos = Vec3::new(3.0, -4.5, 7.25);
        let rot = Quat::from_euler_yxz(0.6, -0.3, 0.25).normalize();
        let scale = Vec3::new(1.5, 2.0, 0.75);
        let m = Mat4::from_trs(pos, rot, scale);
        let (dp, dr, ds) = m.decompose_trs();
        assert!(approx(dp.x, pos.x, 1e-4) && approx(dp.y, pos.y, 1e-4) && approx(dp.z, pos.z, 1e-4));
        assert!(approx(ds.x, scale.x, 1e-4) && approx(ds.y, scale.y, 1e-4) && approx(ds.z, scale.z, 1e-4));
        let rebuilt = Mat4::from_trs(dp, dr, ds);
        for i in 0..16 {
            assert!(approx(m.0[i], rebuilt.0[i], 1e-4), "index {} differed: {} vs {}", i, m.0[i], rebuilt.0[i]);
        }
    }

    #[test]
    fn webgpu_perspective_maps_near_to_zero_and_far_to_one() {
        let proj = Mat4::perspective_webgpu(FRAC_PI_2, 1.0, 1.0, 100.0);
        let view = Mat4::look_at_rh(Vec3::new(0.0, 0.0, 0.0), Vec3::new(0.0, 0.0, -1.0), Vec3::new(0.0, 1.0, 0.0));
        let vp = proj.mul(view);

        let clip_z = |p: Vec3| -> f32 {
            let m = vp.0;
            let z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14];
            let w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
            z / w
        };
        assert!(approx(clip_z(Vec3::new(0.0, 0.0, -1.0)), 0.0, 1e-4));
        assert!(approx(clip_z(Vec3::new(0.0, 0.0, -100.0)), 1.0, 1e-4));
    }

    #[test]
    fn frustum_culls_spheres_accurately() {
        let proj = Mat4::perspective_webgpu(FRAC_PI_2, 1.0, 0.5, 50.0);
        let view = Mat4::look_at_rh(Vec3::ZERO, Vec3::new(0.0, 0.0, -1.0), Vec3::new(0.0, 1.0, 0.0));
        let frustum = Frustum::from_view_proj_webgpu(proj.mul(view));

        assert!(frustum.intersects_sphere(BoundingSphere { center: Vec3::new(0.0, 0.0, -10.0), radius: 1.0 }));
        assert!(!frustum.intersects_sphere(BoundingSphere { center: Vec3::new(0.0, 0.0, 5.0), radius: 1.0 }));
        assert!(!frustum.intersects_sphere(BoundingSphere { center: Vec3::new(50.0, 0.0, -10.0), radius: 1.0 }));
        assert!(!frustum.intersects_sphere(BoundingSphere { center: Vec3::new(0.0, 0.0, -60.0), radius: 1.0 }));
    }

    #[test]
    fn ray_sphere_intersection_returns_nearest_positive_t() {
        let ray = Ray { origin: Vec3::new(0.0, 0.0, 5.0), direction: Vec3::new(0.0, 0.0, -1.0) };
        let hit = ray.intersect_sphere(BoundingSphere { center: Vec3::ZERO, radius: 1.0 });
        assert!(hit.is_some());
        assert!(approx(hit.unwrap(), 4.0, 1e-5));

        let miss = ray.intersect_sphere(BoundingSphere { center: Vec3::new(5.0, 0.0, 0.0), radius: 1.0 });
        assert!(miss.is_none());

        let behind = ray.intersect_sphere(BoundingSphere { center: Vec3::new(0.0, 0.0, 10.0), radius: 1.0 });
        assert!(behind.is_none());
    }

    #[test]
    fn quat_slerp_and_mat4_inverse_are_exact() {
        let q0 = Quat::IDENTITY;
        let q1 = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2);
        let qmid = q0.slerp(q1, 0.5);
        let expected = Quat::from_axis_angle(Vec3::new(0.0, 1.0, 0.0), FRAC_PI_2 * 0.5);
        assert!(approx(qmid.y, expected.y, 1e-4) && approx(qmid.w, expected.w, 1e-4));

        let m = Mat4::from_trs(
            Vec3::new(3.0, -2.0, 5.0),
            Quat::from_euler_yxz(0.5, -0.3, 0.2),
            Vec3::new(1.5, 2.0, 0.5),
        );
        let inv = m.inverse().expect("TRS matrix must be invertible");
        let prod = m.mul(inv);
        for (a, b) in prod.0.iter().zip(Mat4::IDENTITY.0.iter()) {
            assert!(approx(*a, *b, 1e-4));
        }
    }

    #[test]
    fn determinant3x3_and_normal_matrix_handle_negative_nonuniform_and_shear() {
        // 1. Negative X scale: det = -1, outward +X normal maps to -X, +Z stays +Z
        let neg_x = Mat4::from_trs(Vec3::ZERO, Quat::IDENTITY, Vec3::new(-1.0, 1.0, 1.0));
        assert!(approx(neg_x.determinant3x3(), -1.0, 1e-5));
        let nx = neg_x.transform_normal(Vec3::new(1.0, 0.0, 0.0));
        assert!(approx(nx.x, -1.0, 1e-5) && approx(nx.y, 0.0, 1e-5) && approx(nx.z, 0.0, 1e-5));
        let nz = neg_x.transform_normal(Vec3::new(0.0, 0.0, 1.0));
        assert!(approx(nz.x, 0.0, 1e-5) && approx(nz.y, 0.0, 1e-5) && approx(nz.z, 1.0, 1e-5));

        // 2. Two negative axes: det > 0
        let neg_xy = Mat4::from_trs(Vec3::ZERO, Quat::IDENTITY, Vec3::new(-2.0, -3.0, 4.0));
        assert!(approx(neg_xy.determinant3x3(), 24.0, 1e-4));

        // 3. Non-uniform scale + rotation (sheared world matrix): transformed normal remains orthogonal to transformed tangent!
        let parent = Mat4::from_trs(Vec3::ZERO, Quat::IDENTITY, Vec3::new(4.0, 1.0, 0.5));
        let child = Mat4::from_trs(Vec3::ZERO, Quat::from_axis_angle(Vec3::new(0.0, 0.0, 1.0), 0.7), Vec3::ONE);
        let sheared = parent.mul(child);
        let n_local = Vec3::new(0.0, 1.0, 0.0);
        let t_local = Vec3::new(1.0, 0.0, 0.0);
        let n_world = sheared.transform_normal(n_local);
        let t_world = sheared.transform_point(t_local).sub(sheared.transform_point(Vec3::ZERO)).normalize();
        assert!(approx(n_world.length(), 1.0, 1e-5));
        assert!(approx(n_world.dot(t_world), 0.0, 1e-5), "normal must remain orthogonal to tangent under shear");

        // 4. Singular zero-scale matrix never yields NaN
        let zero = Mat4::from_trs(Vec3::ZERO, Quat::IDENTITY, Vec3::ZERO);
        assert!(approx(zero.determinant3x3(), 0.0, 1e-6));
        let n_safe = zero.transform_normal(Vec3::new(0.0, 0.0, 1.0));
        assert!(n_safe.x.is_finite() && n_safe.y.is_finite() && n_safe.z.is_finite());
        assert!(approx(n_safe.length(), 1.0, 1e-5));
    }
}
