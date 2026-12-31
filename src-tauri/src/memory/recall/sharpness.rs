//! Memory clarity computation based on character sharpness and memory age.
//!
//! Sharpness `1.0` means perfect recall (robot); `0.0` means amnesia.
//! Human-range characters (0.1–0.99) experience temporal degradation.

/// How clearly a character remembers something.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryClarity {
    /// Perfect recall — full detail, timestamps, exact quotes.
    Crystal,
    /// Good recall — full content preserved.
    Clear,
    /// Partial recall — gist intact but specifics lost.
    Fuzzy,
    /// Barely remembered — only a vague sense remains.
    Vague,
    /// Completely forgotten — excluded from prompts.
    Gone,
}

/// Compute how clearly a character remembers something.
///
/// - `base_sharpness` `1.0` = perfect recall (robot), `0.0` = amnesia
/// - `age_seconds` = seconds since the memory was formed
///
/// Special case: `base_sharpness >= 1.0` always returns [`Crystal`](MemoryClarity::Crystal).
pub fn compute_memory_clarity(base_sharpness: f32, age_seconds: i64) -> MemoryClarity {
    // Perfect recall — no degradation regardless of age.
    if base_sharpness >= 1.0 {
        return MemoryClarity::Crystal;
    }

    let age_days = age_seconds.max(0) / 86_400;

    let age_penalty = match age_days {
        0 => 0.0,
        1..=7 => 0.05,
        8..=30 => 0.15,
        31..=180 => 0.30,
        _ => 0.50,
    };

    let effective = (base_sharpness - age_penalty).max(0.0);
    match effective {
        e if e > 0.8 => MemoryClarity::Crystal,
        e if e > 0.5 => MemoryClarity::Clear,
        e if e > 0.3 => MemoryClarity::Fuzzy,
        e if e > 0.1 => MemoryClarity::Vague,
        _ => MemoryClarity::Gone,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn robot_always_crystal() {
        // Sharpness 1.0 → always Crystal regardless of age
        assert_eq!(compute_memory_clarity(1.0, 0), MemoryClarity::Crystal);
        assert_eq!(
            compute_memory_clarity(1.0, 86_400 * 365),
            MemoryClarity::Crystal
        );
        assert_eq!(
            compute_memory_clarity(1.0, 86_400 * 365 * 10),
            MemoryClarity::Crystal
        );
        // Also above 1.0
        assert_eq!(
            compute_memory_clarity(1.5, 86_400 * 365 * 100),
            MemoryClarity::Crystal
        );
    }

    #[test]
    fn human_degrades_over_time() {
        let sharpness = 0.85;
        // Today: effective 0.85 → Crystal
        assert_eq!(compute_memory_clarity(sharpness, 0), MemoryClarity::Crystal);
        // 3 days ago: effective 0.85 - 0.05 = 0.80 → NOT > 0.8, so Clear
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 3),
            MemoryClarity::Clear
        );
        // 15 days ago: effective 0.85 - 0.15 = 0.70 → Clear
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 15),
            MemoryClarity::Clear
        );
        // 6 months ago: effective 0.85 - 0.30 = 0.55 → Clear
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 90),
            MemoryClarity::Clear
        );
        // 1 year ago: effective 0.85 - 0.50 = 0.35 → Fuzzy
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 365),
            MemoryClarity::Fuzzy
        );
        // 2 years ago: same penalty bracket → still Fuzzy
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 730),
            MemoryClarity::Fuzzy
        );
    }

    #[test]
    fn low_sharpness_degrades_fast() {
        let sharpness = 0.4;
        // Today: effective 0.4 → Fuzzy
        assert_eq!(compute_memory_clarity(sharpness, 0), MemoryClarity::Fuzzy);
        // 3 days: effective 0.35 → Fuzzy
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 3),
            MemoryClarity::Fuzzy
        );
        // 15 days: effective 0.25 → Vague
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 15),
            MemoryClarity::Vague
        );
        // 6 months: effective 0.10 → NOT > 0.1, so Gone
        assert_eq!(
            compute_memory_clarity(sharpness, 86_400 * 90),
            MemoryClarity::Gone
        );
    }

    #[test]
    fn amnesia_always_gone() {
        assert_eq!(compute_memory_clarity(0.0, 0), MemoryClarity::Gone);
        assert_eq!(compute_memory_clarity(0.0, 86_400), MemoryClarity::Gone);
    }
}
