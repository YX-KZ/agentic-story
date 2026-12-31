//! Types for LLM communication
//!
//! These match the OpenAI-compatible API format used by llama-server.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A chat message
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    /// Chain-of-thought reasoning (e.g., Gemma 4 thinking mode).
    /// Present when the model emits reasoning separately from content.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_content: Option<String>,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system".to_string(),
            content: content.into(),
            reasoning_content: None,
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".to_string(),
            content: content.into(),
            reasoning_content: None,
        }
    }
}

/// Request body for chat completions
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionRequest {
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop: Option<Vec<String>>,
    /// Penalizes repeated tokens. 1.0 = no penalty, 1.1–1.3 = recommended range.
    /// Prevents the model from looping the same phrases.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_penalty: Option<f32>,
    /// How many recent tokens to apply repeat_penalty over (llama.cpp default: 64).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_last_n: Option<i32>,
    /// Include prompt-processing progress in streaming responses.
    /// llama.cpp emits prompt_progress with total/cache/processed counters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_progress: Option<bool>,
    /// Enable KV cache reuse for prompt prefix matching.
    /// When true, llama-server skips recomputation of tokens whose KV values
    /// are already cached from a previous request in the same slot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_prompt: Option<bool>,
    /// Pin this request to a specific slot.
    /// Used to isolate completion KV cache (slot 0) from embedding KV cache (slot 1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id_slot: Option<i32>,
    /// Structured output constraint passed through to llama.cpp / OpenAI-compatible APIs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_format: Option<Value>,
}

impl ChatCompletionRequest {
    pub fn new(messages: Vec<ChatMessage>) -> Self {
        Self {
            messages,
            model: None,
            temperature: None,
            top_p: None,
            max_tokens: None,
            stream: false,
            stop: None,
            repeat_penalty: None,
            repeat_last_n: None,
            return_progress: None,
            cache_prompt: Some(true),
            id_slot: Some(0), // Pin completions to slot 0 by default
            response_format: None,
        }
    }

    pub fn with_cache_prompt(mut self, enabled: bool) -> Self {
        self.cache_prompt = Some(enabled);
        self
    }

    pub fn with_slot(mut self, slot: i32) -> Self {
        self.id_slot = Some(slot);
        self
    }

    pub fn with_temperature(mut self, temp: f32) -> Self {
        self.temperature = Some(temp);
        self
    }

    pub fn with_max_tokens(mut self, tokens: u32) -> Self {
        self.max_tokens = Some(tokens);
        self
    }

    pub fn with_repeat_penalty(mut self, penalty: f32, last_n: Option<i32>) -> Self {
        self.repeat_penalty = Some(penalty);
        self.repeat_last_n = last_n;
        self
    }

    pub fn with_return_progress(mut self, enabled: bool) -> Self {
        self.return_progress = Some(enabled);
        self
    }

    pub fn with_response_format(mut self, response_format: Value) -> Self {
        self.response_format = Some(response_format);
        self
    }
}

#[cfg(test)]
mod request_serialization_tests {
    use super::*;

    fn body(request: &ChatCompletionRequest) -> serde_json::Value {
        serde_json::to_value(request).unwrap()
    }

    /// `response_format` is the one field llama.cpp turns into a grammar; it
    /// must be absent from the body (not `null`) unless a schema was attached.
    #[test]
    fn response_format_is_omitted_until_set() {
        let plain = ChatCompletionRequest::new(vec![ChatMessage::user("hi")]);
        let plain_body = body(&plain);
        assert!(plain_body.get("response_format").is_none());
        assert_eq!(plain_body["stream"], false);
        assert_eq!(plain_body["id_slot"], 0);
        assert_eq!(plain_body["cache_prompt"], true);

        let schema = serde_json::json!({
            "type": "json_schema",
            "json_schema": { "schema": { "type": "object" } }
        });
        let constrained = plain.clone().with_response_format(schema.clone());
        let constrained_body = body(&constrained);
        assert_eq!(constrained_body["response_format"], schema);
    }

    /// Optional sampler knobs stay out of the body until a builder sets them.
    #[test]
    fn unset_optionals_are_omitted() {
        let request = ChatCompletionRequest::new(vec![ChatMessage::user("hi")]);
        let b = body(&request);
        for key in ["model", "temperature", "top_p", "max_tokens", "stop",
                    "repeat_penalty", "repeat_last_n", "return_progress"] {
            assert!(b.get(key).is_none(), "{key} should be omitted");
        }
        let mut tuned = request
            .with_repeat_penalty(1.15, Some(128))
            .with_max_tokens(200);
        tuned.stream = true;
        let b = body(&tuned);
        // f32 → JSON number; compare within float tolerance, not bit-exact.
        let penalty = b["repeat_penalty"].as_f64().unwrap();
        assert!((penalty - 1.15).abs() < 1e-6, "repeat_penalty was {penalty}");
        assert_eq!(b["repeat_last_n"], 128);
        assert_eq!(b["max_tokens"], 200);
        assert_eq!(b["stream"], true);
    }
}

/// A choice in the completion response
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionChoice {
    pub index: u32,
    pub message: ChatMessage,
    pub finish_reason: Option<String>,
}

/// Token usage information
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Usage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub total_tokens: u32,
}

/// Response from chat completions endpoint
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionResponse {
    pub id: String,
    pub object: String,
    pub created: u64,
    pub model: String,
    pub choices: Vec<ChatCompletionChoice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
}

impl ChatCompletionResponse {
    /// Get the content of the first choice
    pub fn content(&self) -> Option<&str> {
        self.choices.first().map(|c| c.message.content.as_str())
    }

    /// Get the reasoning/thinking content of the first choice (if any)
    pub fn reasoning_content(&self) -> Option<&str> {
        self.choices
            .first()
            .and_then(|c| c.message.reasoning_content.as_deref())
    }
}

/// Delta in a streaming response
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionDelta {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Chain-of-thought reasoning token (e.g., Gemma 4 thinking mode).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_content: Option<String>,
}

/// A choice in a streaming response
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionChunkChoice {
    pub index: u32,
    pub delta: ChatCompletionDelta,
    pub finish_reason: Option<String>,
}

/// Streaming response chunk
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatCompletionChunk {
    pub id: String,
    pub object: String,
    pub created: u64,
    pub model: String,
    pub choices: Vec<ChatCompletionChunkChoice>,
    #[serde(default)]
    pub prompt_progress: Option<PromptProgress>,
}

impl ChatCompletionChunk {
    /// Get the content delta of the first choice
    pub fn content(&self) -> Option<&str> {
        self.choices
            .first()
            .and_then(|c| c.delta.content.as_deref())
    }

    /// Get the reasoning/thinking delta of the first choice (if any)
    pub fn reasoning_content(&self) -> Option<&str> {
        self.choices
            .first()
            .and_then(|c| c.delta.reasoning_content.as_deref())
    }
}

/// Prompt processing progress (llama.cpp return_progress).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptProgress {
    pub total: u32,
    pub cache: u32,
    pub processed: u32,
    pub time_ms: u64,
}

/// Health check response from llama-server
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slots_idle: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slots_processing: Option<u32>,
}

impl HealthResponse {
    pub fn is_ready(&self) -> bool {
        self.status == "ok" || self.status == "no slot available"
    }
}

/// Server status for frontend
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub model_path: Option<String>,
    pub model_name: Option<String>,
    pub ready: bool,
}

impl Default for ServerStatus {
    fn default() -> Self {
        Self {
            running: false,
            port: None,
            model_path: None,
            model_name: None,
            ready: false,
        }
    }
}
