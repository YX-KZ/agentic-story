//! Flat brute-force vector index for cosine similarity search.
//!
//! Adequate for <10,000 frames. No external dependencies — just loops over `Vec<f32>`.
//! Since 2026-09-30 the recall commands no longer use this type: they search
//! the per-store `EmbeddingCache` matrix in place (`semantic.rs::search_masked`).
//! Kept for `SemanticIndex` (tests and small ad-hoc indexes).

use crate::memory::frame::FrameId;

/// A document in the vector index: a frame ID paired with its embedding.
#[derive(Debug, Clone)]
pub struct VecDocument {
    pub frame_id: FrameId,
    pub embedding: Vec<f32>,
}

/// Flat brute-force vector index using cosine similarity.
#[derive(Debug)]
pub struct VecIndex {
    documents: Vec<VecDocument>,
    dimension: u32,
}

impl VecIndex {
    /// Create a new empty index with the given embedding dimension.
    pub fn new(dimension: u32) -> Self {
        Self {
            documents: Vec::new(),
            dimension,
        }
    }

    /// Add a document (frame + embedding) to the index.
    ///
    /// Skips the entry with a warning if the embedding dimension doesn't match
    /// (e.g., stale cache from a different model).
    pub fn add(&mut self, frame_id: FrameId, embedding: Vec<f32>) {
        if embedding.len() != self.dimension as usize {
            log::warn!(
                "Skipping frame {}: embedding dimension mismatch (expected {}, got {})",
                frame_id,
                self.dimension,
                embedding.len()
            );
            return;
        }
        self.documents.push(VecDocument {
            frame_id,
            embedding,
        });
    }

    /// Remove all documents with the given frame ID.
    pub fn remove(&mut self, frame_id: FrameId) {
        self.documents.retain(|doc| doc.frame_id != frame_id);
    }

    /// Search for the top-k most similar documents to the query embedding.
    ///
    /// Returns `(FrameId, score)` pairs sorted by descending similarity score.
    pub fn search(&self, query: &[f32], top_k: usize) -> Vec<(FrameId, f32)> {
        if self.documents.is_empty() || top_k == 0 {
            return Vec::new();
        }

        let mut scored: Vec<(FrameId, f32)> = self
            .documents
            .iter()
            .map(|doc| (doc.frame_id, cosine_similarity(query, &doc.embedding)))
            .collect();

        // Sort descending by score
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scored.truncate(top_k);
        scored
    }

    /// Number of documents in the index.
    pub fn len(&self) -> usize {
        self.documents.len()
    }

    /// Whether the index is empty.
    pub fn is_empty(&self) -> bool {
        self.documents.is_empty()
    }
}

/// Cosine similarity between two vectors: dot(a, b) / (norm(a) * norm(b)).
///
/// Returns 0.0 if either vector has zero magnitude.
fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0_f32;
    let mut norm_a = 0.0_f32;
    let mut norm_b = 0.0_f32;

    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }

    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom == 0.0 {
        0.0
    } else {
        dot / denom
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_returns_correct_ranking() {
        let mut index = VecIndex::new(3);

        // Three vectors: query is closest to vec_c, then vec_a, then vec_b
        let vec_a = vec![1.0, 0.0, 0.0]; // points along x-axis
        let vec_b = vec![0.0, 1.0, 0.0]; // points along y-axis (orthogonal to query)
        let vec_c = vec![1.0, 0.5, 0.0]; // closer to query direction

        index.add(1, vec_a);
        index.add(2, vec_b);
        index.add(3, vec_c);

        let query = vec![1.0, 0.3, 0.0]; // mostly x, a bit of y
        let results = index.search(&query, 3);

        assert_eq!(results.len(), 3);
        // vec_c (id=3) should be most similar to query
        assert_eq!(results[0].0, 3);
        // vec_a (id=1) should be second
        assert_eq!(results[1].0, 1);
        // vec_b (id=2) should be least similar
        assert_eq!(results[2].0, 2);

        // All scores should be between 0 and 1
        for (_, score) in &results {
            assert!(*score >= 0.0 && *score <= 1.0);
        }
    }

    #[test]
    fn empty_index_returns_empty() {
        let index = VecIndex::new(3);
        let results = index.search(&[1.0, 0.0, 0.0], 5);
        assert!(results.is_empty());
    }

    #[test]
    fn zero_top_k_returns_empty() {
        let mut index = VecIndex::new(2);
        index.add(1, vec![1.0, 0.0]);
        let results = index.search(&[1.0, 0.0], 0);
        assert!(results.is_empty());
    }

    #[test]
    fn remove_removes_document() {
        let mut index = VecIndex::new(2);
        index.add(1, vec![1.0, 0.0]);
        index.add(2, vec![0.0, 1.0]);
        index.add(3, vec![1.0, 1.0]);

        assert_eq!(index.len(), 3);

        index.remove(2);
        assert_eq!(index.len(), 2);

        let results = index.search(&[0.0, 1.0], 3);
        // Frame 2 should not appear
        assert!(results.iter().all(|(id, _)| *id != 2));
    }

    #[test]
    fn identical_vectors_have_similarity_one() {
        let a = vec![1.0, 2.0, 3.0];
        let score = cosine_similarity(&a, &a);
        assert!((score - 1.0).abs() < 1e-6);
    }

    #[test]
    fn orthogonal_vectors_have_similarity_zero() {
        let a = vec![1.0, 0.0];
        let b = vec![0.0, 1.0];
        let score = cosine_similarity(&a, &b);
        assert!(score.abs() < 1e-6);
    }

    #[test]
    fn top_k_truncates() {
        let mut index = VecIndex::new(2);
        index.add(1, vec![1.0, 0.0]);
        index.add(2, vec![0.9, 0.1]);
        index.add(3, vec![0.8, 0.2]);
        index.add(4, vec![0.0, 1.0]);

        let results = index.search(&[1.0, 0.0], 2);
        assert_eq!(results.len(), 2);
    }
}
