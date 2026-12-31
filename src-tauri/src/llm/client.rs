//! HTTP client for llama-server communication
//!
//! Provides chat completions (streaming and non-streaming) via the OpenAI-compatible API.

use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;
use serde_json::Value;

use super::types::{ChatCompletionChunk, ChatCompletionRequest, ChatCompletionResponse};

/// HTTP client for communicating with llama-server
#[derive(Clone)]
pub struct LlamaClient {
    /// HTTP client instance
    client: Client,
    /// Base URL (e.g., "http://127.0.0.1:8080")
    base_url: String,
}

impl LlamaClient {
    /// Startup verification is user-cancellable, with no elapsed-time limit.
    pub fn for_verification(port: u16) -> Self {
        Self {
            client: Client::builder().no_proxy().build().expect("Failed to create HTTP client"),
            base_url: format!("http://127.0.0.1:{port}"),
        }
    }

    /// Create a new client for the given port
    pub fn new(port: u16) -> Self {
        let client = Client::builder()
            // llama-server is always local. Avoid macOS system-proxy lookup
            // failures and never route private prompts through a configured
            // HTTP proxy.
            .no_proxy()
            .timeout(Duration::from_secs(300)) // 5 min timeout for long generations
            .build()
            .expect("Failed to create HTTP client");

        Self {
            client,
            base_url: format!("http://127.0.0.1:{}", port),
        }
    }

    /// Send a chat completion request (non-streaming)
    pub async fn chat(
        &self,
        request: &ChatCompletionRequest,
    ) -> Result<ChatCompletionResponse, String> {
        let url = format!("{}/v1/chat/completions", self.base_url);

        let response = self
            .client
            .post(&url)
            .json(request)
            .send()
            .await
            .map_err(|e| format!("Request failed: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            return Err(format!("Chat completion failed ({}): {}", status, text));
        }

        response
            .json()
            .await
            .map_err(|e| format!("Failed to parse response: {}", e))
    }

    /// Send a streaming chat completion request
    /// Returns a stream of chunks
    pub async fn chat_stream(
        &self,
        request: &ChatCompletionRequest,
    ) -> Result<impl futures_util::Stream<Item = Result<ChatCompletionChunk, String>>, String> {
        // Ensure streaming is enabled
        let mut req = request.clone();
        req.stream = true;

        let url = format!("{}/v1/chat/completions", self.base_url);

        let response = self
            .client
            .post(&url)
            .json(&req)
            .send()
            .await
            .map_err(|e| format!("Request failed: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            return Err(format!("Chat completion failed ({}): {}", status, text));
        }

        // TCP chunk boundaries are unrelated to SSE line boundaries. Keep raw
        // bytes until a complete line arrives so split JSON and split UTF-8
        // sequences cannot become spurious parse failures. The trailing None
        // flushes a final unterminated line if a server closes abruptly.
        let framed = response
            .bytes_stream()
            .map(Some)
            .chain(futures_util::stream::once(async { None }));
        let flat_stream = framed
            .scan(SseLineDecoder::default(), |decoder, item| {
                let parsed = match item {
                    Some(Ok(bytes)) => decoder.push(&bytes),
                    Some(Err(e)) => vec![Err(format!("Stream error: {}", e))],
                    None => decoder.finish(),
                };
                futures_util::future::ready(Some(futures_util::stream::iter(parsed)))
            })
            .flatten();

        Ok(flat_stream)
    }

    /// Query the /slots endpoint for KV cache diagnostics.
    /// Returns raw JSON with slot state including cached token counts.
    pub async fn get_slots(&self) -> Result<serde_json::Value, String> {
        let url = format!("{}/slots", self.base_url);

        let response = self
            .client
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| format!("Slots request failed: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            return Err(format!("Slots request failed ({}): {}", status, text));
        }

        response
            .json()
            .await
            .map_err(|e| format!("Failed to parse slots response: {}", e))
    }
}

/// Stateful line decoder for llama-server's SSE response. A single SSE `data:`
/// record is one line; blank event separators and non-data fields are ignored.
#[derive(Default)]
struct SseLineDecoder {
    pending: Vec<u8>,
}

impl SseLineDecoder {
    const MAX_PENDING_BYTES: usize = 8 * 1024 * 1024;

    fn push(&mut self, bytes: &[u8]) -> Vec<Result<ChatCompletionChunk, String>> {
        self.pending.extend_from_slice(bytes);
        let mut results = Vec::new();

        while let Some(newline) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line = self.pending.drain(..=newline).collect::<Vec<_>>();
            if let Some(result) = parse_sse_line(&line) {
                results.push(result);
            }
        }

        if self.pending.len() > Self::MAX_PENDING_BYTES {
            self.pending.clear();
            results.push(Err(format!(
                "llama-server stream line exceeded {} bytes",
                Self::MAX_PENDING_BYTES
            )));
        }

        results
    }

    fn finish(&mut self) -> Vec<Result<ChatCompletionChunk, String>> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let line = std::mem::take(&mut self.pending);
        parse_sse_line(&line).into_iter().collect()
    }
}

fn parse_sse_line(line: &[u8]) -> Option<Result<ChatCompletionChunk, String>> {
    let line = match std::str::from_utf8(line) {
        Ok(line) => line.trim(),
        Err(e) => return Some(Err(format!("Invalid UTF-8 in llama-server stream: {e}"))),
    };
    let data = line.strip_prefix("data:")?.trim_start();
    if data.is_empty() || data == "[DONE]" {
        return None;
    }

    Some(parse_sse_data(data))
}

fn parse_sse_data(data: &str) -> Result<ChatCompletionChunk, String> {
    let value: Value = serde_json::from_str(data)
        .map_err(|e| format!("Failed to parse llama-server SSE JSON: {e} - {data}"))?;

    if let Some(error) = value.get("error") {
        let code = error
            .get("code")
            .map(|value| match value {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            })
            .unwrap_or_else(|| "unknown".to_string());
        let kind = error
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("server_error");
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("unknown llama-server error");
        return Err(format!("llama-server error {code} ({kind}): {message}"));
    }

    serde_json::from_value(value)
        .map_err(|e| format!("Failed to parse llama-server completion chunk: {e} - {data}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_sse_chunk() {
        let sse = r#"data: {"id":"chatcmpl-123","object":"chat.completion.chunk","created":1234567890,"model":"test","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}"#;

        let chunk = parse_sse_line(sse.as_bytes()).unwrap().unwrap();
        assert_eq!(chunk.content(), Some("Hello"));
    }

    #[test]
    fn test_parse_sse_done() {
        let sse = "data: [DONE]";
        assert!(parse_sse_line(sse.as_bytes()).is_none());
    }

    #[test]
    fn test_parse_sse_chunks_multi_line() {
        let sse = concat!(
            r#"data: {"id":"1","object":"chat.completion.chunk","created":1234567890,"model":"test","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}"#,
            "\n\n",
            r#"data: {"id":"2","object":"chat.completion.chunk","created":1234567890,"model":"test","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}"#,
            "\n\n",
        );

        let results = SseLineDecoder::default().push(sse.as_bytes());
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].as_ref().unwrap().content(), Some("Hello"));
        assert_eq!(results[1].as_ref().unwrap().content(), Some(" world"));
    }

    #[test]
    fn test_parse_sse_chunks_with_done() {
        let sse = concat!(
            r#"data: {"id":"1","object":"chat.completion.chunk","created":1234567890,"model":"test","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}"#,
            "\n\n",
            "data: [DONE]\n\n",
        );

        let results = SseLineDecoder::default().push(sse.as_bytes());
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].as_ref().unwrap().content(), Some("Hi"));
    }

    #[test]
    fn test_sse_error_envelope_is_not_reported_as_missing_id() {
        let line =
            br#"data: {"error":{"code":500,"message":"compute error.","type":"server_error"}}"#;
        let error = parse_sse_line(line).unwrap().unwrap_err();
        assert_eq!(
            error,
            "llama-server error 500 (server_error): compute error."
        );
    }

    #[test]
    fn test_sse_decoder_handles_split_json_and_utf8() {
        let sse = concat!(
            r#"data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"héllo"},"finish_reason":null}]}"#,
            "\n\n",
        );
        let bytes = sse.as_bytes();
        let split = sse.find('é').unwrap() + 1; // split inside the two-byte character
        let mut decoder = SseLineDecoder::default();
        assert!(decoder.push(&bytes[..split]).is_empty());
        let results = decoder.push(&bytes[split..]);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].as_ref().unwrap().content(), Some("héllo"));
    }

    #[test]
    fn test_sse_decoder_flushes_unterminated_final_line() {
        let sse = r#"data: {"id":"1","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"content":"bye"},"finish_reason":null}]}"#;
        let mut decoder = SseLineDecoder::default();
        assert!(decoder.push(sse.as_bytes()).is_empty());
        let results = decoder.finish();
        assert_eq!(results[0].as_ref().unwrap().content(), Some("bye"));
    }

    #[test]
    fn test_client_url() {
        let client = LlamaClient::new(8080);
        assert_eq!(client.base_url, "http://127.0.0.1:8080");
    }
}
