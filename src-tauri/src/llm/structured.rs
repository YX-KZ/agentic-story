//! Grammar-constrained output — the ONE gate for `response_format`.
//!
//! Every caller that expects a structured reply attaches its JSON schema; this
//! module decides whether the schema actually reaches llama-server. llama.cpp
//! turns `response_format.json_schema.schema` into a GBNF grammar and masks
//! each sampled token with it, so the reply can only take the shape the
//! parser expects: no code fences, no `"dialogue": [...]` where a string was
//! asked for, no stray prose. The mask is applied per token, so streaming is
//! unaffected (measured 2026-11-03: deltas every ~17 ms, first token at the
//! same time as without a grammar).
//!
//! The gate is `settings.llm.json_grammar` (default on). Off ⇒ no request
//! carries a schema and the lenient parsers alone decide — byte-identical
//! request bodies to the pre-grammar app, which is what makes the switch a
//! real rollback. Read per request: flipping it needs no relaunch.
//!
//! Thinking and grammar: a grammar constrains EVERY sampled token, reasoning
//! tokens included (llama.cpp #20345), which is why the server runs
//! `--reasoning off`. The `thinking_budget` added to `max_tokens` exists for
//! reasoning headroom, so a grammar-constrained request does not add it — the
//! budget would only lengthen a runaway string.

use serde_json::Value;

use super::types::ChatCompletionRequest;

/// What the gate decided for one request — for the Transparency log and for
/// callers whose parsing differs under a grammar (e.g. compaction's
/// stop-sequence repair is only needed without one).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StructuredOutput {
    /// A schema was offered AND the switch is on ⇒ the request carries it.
    pub applied: bool,
    /// `max_tokens` as sent: the caller's value under a grammar, otherwise
    /// the caller's value plus `thinking_budget`.
    pub effective_max_tokens: Option<u32>,
    /// The thinking headroom actually added (0 under a grammar).
    pub thinking_budget_added: u32,
}

impl StructuredOutput {
    /// Why no thinking budget was added, for the log; `None` when it was.
    pub fn thinking_disabled_reason(&self) -> Option<&'static str> {
        self.applied.then_some("response_format set")
    }
}

/// Apply (or withhold) a `response_format` and set `max_tokens` accordingly.
///
/// `format` is the caller's schema (`None` for free-text calls), `max_tokens`
/// the caller's reply budget, `thinking_budget` from settings, `json_grammar`
/// the switch. Pure: no settings read here, so tests can pin both branches.
pub fn apply_structured_output(
    mut request: ChatCompletionRequest,
    format: Option<Value>,
    max_tokens: Option<u32>,
    thinking_budget: u32,
    json_grammar: bool,
) -> (ChatCompletionRequest, StructuredOutput) {
    let applied = json_grammar && format.is_some();
    let thinking_budget_added = if applied { 0 } else { thinking_budget };
    let effective_max_tokens = max_tokens.map(|t| t + thinking_budget_added);

    if let Some(tokens) = effective_max_tokens {
        request = request.with_max_tokens(tokens);
    }
    if applied {
        if let Some(format) = format {
            request = request.with_response_format(format);
        }
    }

    (
        request,
        StructuredOutput {
            applied,
            effective_max_tokens,
            thinking_budget_added,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::types::ChatMessage;
    use serde_json::json;

    const BUDGET: u32 = 1024;

    fn schema() -> Value {
        json!({
            "type": "json_schema",
            "json_schema": {
                "name": "character_reply",
                "schema": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "dialogue": { "type": "string" },
                        "internal": { "type": "string" },
                        "expression": { "type": "string" }
                    },
                    "required": ["dialogue", "internal", "expression"]
                }
            }
        })
    }

    /// The streaming dialogue request exactly as `stream_completion` built it
    /// before the gate existed.
    fn legacy_stream_request(max_tokens: u32) -> ChatCompletionRequest {
        ChatCompletionRequest::new(vec![
            ChatMessage::system("You are guide."),
            ChatMessage::user("Say hello."),
        ])
        .with_return_progress(true)
        .with_repeat_penalty(1.15, Some(128))
        .with_temperature(0.7)
        .with_max_tokens(max_tokens + BUDGET)
        .with_slot(3)
        .with_cache_prompt(true)
    }

    /// The helper's input: the same request minus the fields the helper owns.
    fn gated_stream_request() -> ChatCompletionRequest {
        ChatCompletionRequest::new(vec![
            ChatMessage::system("You are guide."),
            ChatMessage::user("Say hello."),
        ])
        .with_return_progress(true)
        .with_repeat_penalty(1.15, Some(128))
        .with_temperature(0.7)
        .with_slot(3)
        .with_cache_prompt(true)
    }

    #[test]
    fn switch_on_attaches_the_schema_and_skips_thinking_headroom() {
        let (req, decision) =
            apply_structured_output(gated_stream_request(), Some(schema()), Some(200), BUDGET, true);
        assert!(decision.applied);
        assert_eq!(decision.effective_max_tokens, Some(200));
        assert_eq!(decision.thinking_budget_added, 0);
        assert_eq!(decision.thinking_disabled_reason(), Some("response_format set"));
        assert_eq!(req.max_tokens, Some(200));
        assert_eq!(req.response_format, Some(schema()));
    }

    /// ROLLBACK: with the switch off, the body is byte-identical to the
    /// pre-grammar request — same fields, same values, same key order.
    #[test]
    fn switch_off_reproduces_the_legacy_body_exactly() {
        let (req, decision) =
            apply_structured_output(gated_stream_request(), Some(schema()), Some(200), BUDGET, false);
        assert!(!decision.applied);
        assert_eq!(decision.effective_max_tokens, Some(200 + BUDGET));
        assert_eq!(decision.thinking_budget_added, BUDGET);
        assert_eq!(decision.thinking_disabled_reason(), None);
        assert_eq!(
            serde_json::to_string(&req).unwrap(),
            serde_json::to_string(&legacy_stream_request(200)).unwrap()
        );
        assert!(serde_json::to_value(&req).unwrap().get("response_format").is_none());
    }

    /// A free-text call (no schema) is untouched by the switch: thinking
    /// headroom is added either way and nothing is constrained.
    #[test]
    fn no_schema_means_no_grammar_regardless_of_the_switch() {
        for switch in [true, false] {
            let (req, decision) =
                apply_structured_output(gated_stream_request(), None, Some(60), BUDGET, switch);
            assert!(!decision.applied, "switch={switch}");
            assert_eq!(req.max_tokens, Some(60 + BUDGET));
            assert!(req.response_format.is_none());
        }
    }

    /// No `max_tokens` from the caller ⇒ none sent (llama-server's default),
    /// with or without a grammar.
    #[test]
    fn absent_max_tokens_stays_absent() {
        let (req, decision) =
            apply_structured_output(gated_stream_request(), Some(schema()), None, BUDGET, true);
        assert!(decision.applied);
        assert_eq!(decision.effective_max_tokens, None);
        assert_eq!(req.max_tokens, None);
    }
}
