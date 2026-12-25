//! Generational entity handle packed into a single `u32`.
//! Bits 0..20: slot index (up to 1,048,574 active slots; slot 0xFFFFF reserved for NONE).
//! Bits 20..32: generation counter (1..4094, wrapping safely without colliding with 0 or NONE).

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct EntityId(pub u32);

impl EntityId {
    pub const NONE: EntityId = EntityId(u32::MAX);
    pub const SLOT_MASK: u32 = 0x000F_FFFF;
    pub const GEN_SHIFT: u32 = 20;
    pub const MAX_SLOTS: u32 = Self::SLOT_MASK; // slots 0..MAX_SLOTS-1
    pub const MAX_GEN: u16 = 4094;

    #[inline]
    pub const fn new(slot: u32, generation: u16) -> Self {
        Self(((generation as u32) << Self::GEN_SHIFT) | (slot & Self::SLOT_MASK))
    }

    #[inline]
    pub const fn slot(self) -> u32 {
        self.0 & Self::SLOT_MASK
    }

    #[inline]
    pub const fn generation(self) -> u16 {
        (self.0 >> Self::GEN_SHIFT) as u16
    }

    #[inline]
    pub const fn is_none(self) -> bool {
        self.0 == u32::MAX
    }

    #[inline]
    pub const fn next_generation(gen: u16) -> u16 {
        if gen >= Self::MAX_GEN {
            1
        } else {
            gen + 1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_and_unpacks_slot_and_generation() {
        let id = EntityId::new(42_123, 7);
        assert!(!id.is_none());
        assert_eq!(id.slot(), 42_123);
        assert_eq!(id.generation(), 7);
    }

    #[test]
    fn wraps_generation_without_hitting_zero_or_sentinel() {
        let mut g: u16 = 1;
        for _ in 0..4094 {
            g = EntityId::next_generation(g);
            assert!((1..=4094).contains(&g));
        }
        let wrapped = EntityId::next_generation(4094);
        assert_eq!(wrapped, 1);
    }

    #[test]
    fn max_valid_slot_never_equals_none() {
        let id = EntityId::new(EntityId::MAX_SLOTS - 1, 4094);
        assert!(!id.is_none());
        assert_eq!(id.slot(), EntityId::MAX_SLOTS - 1);
        assert_eq!(id.generation(), 4094);
    }
}
