//! Service-specific wire formats. Never retry a request with a different service.
use super::{
    claude::{self, media_type, strict_schema},
    error::{ErrorCode, WorkerError},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const DEEPSEEK: &str = "deepseek-flash";
pub const GEMINI: &str = "gemini-3.5-flash-lite";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Deepseek,
    Gemini,
}

impl Provider {
    pub fn parse(id: &str) -> Result<Self, WorkerError> {
        match id {
            "claude" => Ok(Self::Claude),
            "deepseek" => Ok(Self::Deepseek),
            "gemini" => Ok(Self::Gemini),
            _ => Err(WorkerError::new(
                ErrorCode::ModelMissing,
                "설정에서 사용할 AI 서비스를 선택해 주세요.",
            )),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude",
            Self::Deepseek => "DeepSeek",
            Self::Gemini => "Gemini",
        }
    }

    pub fn id(self) -> String {
        self.label().to_ascii_lowercase()
    }

    pub fn key_env(self) -> String {
        format!("BLACKHOLE_{}_API_KEY", self.label().to_ascii_uppercase())
    }

    pub fn service(self) -> String {
        format!("com.malhaedwo.blackhole.{}", self.id())
    }

    pub fn accepts(self, key: &str) -> bool {
        key.len() > 20
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && match self {
                Self::Claude => key.starts_with("sk-ant-"),
                Self::Deepseek => key.starts_with("sk-") && !key.starts_with("sk-ant-"),
                Self::Gemini => !key.starts_with("sk-"),
            }
    }

    pub fn endpoint(self, claude_model: &str) -> (String, String) {
        match self {
            Self::Claude => (
                std::env::var("BLACKHOLE_CLAUDE_URL")
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .unwrap_or_else(|| claude::DEFAULT_URL.into()),
                claude_model.into(),
            ),
            Self::Deepseek => ("https://api.deepseek.com".into(), DEEPSEEK.into()),
            Self::Gemini => (
                "https://generativelanguage.googleapis.com".into(),
                GEMINI.into(),
            ),
        }
    }

    pub fn url(self, base: &str, model: &str, check: bool) -> String {
        let base = base.trim_end_matches('/');
        match (self, check) {
            (Self::Claude, true) => format!("{base}/v1/models/{model}"),
            (Self::Claude, false) => format!("{base}/v1/messages"),
            (Self::Deepseek, true) => format!("{base}/models"),
            (Self::Deepseek, false) => format!("{base}/chat/completions"),
            (Self::Gemini, true) => format!("{base}/v1beta/models/{model}"),
            (Self::Gemini, false) => format!("{base}/v1beta/models/{model}:generateContent"),
        }
    }

    pub fn auth(self, req: ureq::Request, key: &str) -> ureq::Request {
        match self {
            Self::Claude => req
                .set("x-api-key", key)
                .set("anthropic-version", claude::API_VERSION),
            Self::Deepseek => req.set("Authorization", &format!("Bearer {key}")),
            Self::Gemini => req.set("x-goog-api-key", key),
        }
    }

    pub fn error(self, code: u16, body: &str) -> WorkerError {
        if self == Self::Claude {
            return claude::status_error(code, body);
        }
        let (kind, message) = match code {
            401 | 403 => (
                ErrorCode::ApiKeyMissing,
                "키 또는 접근 권한을 확인해 주세요.",
            ),
            400 if body.contains("API_KEY_INVALID") || body.contains("API key not valid") => {
                (ErrorCode::ApiKeyMissing, "키가 올바르지 않습니다.")
            }
            402 => (
                ErrorCode::ApiBilling,
                "잔액 또는 결제 설정을 확인해 주세요.",
            ),
            404 => (
                ErrorCode::ModelMissing,
                "모델 사용 권한과 지원 지역을 확인해 주세요.",
            ),
            429 => (
                ErrorCode::RunnerUnavailable,
                "사용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.",
            ),
            500..=599 => (
                ErrorCode::RunnerUnavailable,
                "서비스가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.",
            ),
            413 => (
                ErrorCode::UnsupportedInput,
                "파일이 너무 큽니다. 나눠서 넣어 주세요.",
            ),
            _ => (ErrorCode::RunnerFailed, "요청을 처리하지 못했습니다."),
        };
        WorkerError::new(
            kind,
            format!("{} API · {message} (HTTP {code})", self.label()),
        )
    }

    pub fn body(
        self,
        model: &str,
        effort: &str,
        limit: u32,
        messages: &[Value],
        schema: &Value,
    ) -> Result<Value, WorkerError> {
        if self == Self::Claude {
            return Ok(claude::request_body_cached(
                model, effort, limit, messages, schema, false,
            ));
        }
        let system = messages
            .iter()
            .filter(|m| m["role"] == "system")
            .filter_map(|m| m["content"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let deep = self == Self::Deepseek;
        let mut turns = vec![];
        let schema = strict_schema(schema);
        if deep {
            turns.push(json!({"role":"system", "content":format!("{system}\n다음 JSON Schema에 맞는 JSON 객체만 반환하세요.\n{schema}")}));
        }
        for m in messages.iter().filter(|m| m["role"] != "system") {
            let mut parts = vec![];
            for pdf in m["documents"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if deep {
                    return Err(WorkerError::new(
                        ErrorCode::UnsupportedInput,
                        "PDF 원본 분석은 Gemini 또는 Claude를 선택해 주세요.",
                    ));
                }
                parts.push(json!({"inlineData":{"mimeType":"application/pdf","data":pdf}}));
            }
            for img in m["images"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let mime = media_type(img);
                parts.push(if deep {
                    json!({"type":"image_url","image_url":{"url":format!("data:{mime};base64,{img}")}})
                } else {
                    json!({"inlineData":{"mimeType":mime,"data":img}})
                });
            }
            let text = m["content"].as_str().unwrap_or("");
            if deep {
                let content = if parts.is_empty() {
                    json!(text)
                } else {
                    parts.push(json!({"type":"text","text":text}));
                    Value::Array(parts)
                };
                turns.push(json!({"role":m["role"],"content":content}));
            } else {
                let role = if m["role"] == "assistant" {
                    "model"
                } else {
                    "user"
                };
                parts.push(json!({"text":text}));
                turns.push(json!({"role":role,"parts":parts}));
            }
        }
        Ok(if deep {
            json!({"model":model, "messages":turns, "max_tokens":limit, "thinking":{"type":"disabled"}, "response_format":{"type":"json_object"}})
        } else {
            json!({"systemInstruction":{"parts":[{"text":system}]}, "contents":turns,
                "generationConfig":{"responseMimeType":"application/json","responseJsonSchema":schema,"maxOutputTokens":limit}})
        })
    }

    pub fn read(self, v: &Value, schema: &Value) -> Result<String, WorkerError> {
        let text = match self {
            Self::Claude => return claude::read_response(v),
            Self::Deepseek if v["choices"][0]["finish_reason"] == "stop" => v["choices"][0]
                ["message"]["content"]
                .as_str()
                .unwrap_or("")
                .to_owned(),
            Self::Gemini if v["candidates"][0]["finishReason"] == "STOP" => v["candidates"][0]
                ["content"]["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| p["thought"] != true)
                .filter_map(|p| p["text"].as_str())
                .collect(),
            _ => String::new(),
        };
        if !serde_json::from_str::<Value>(&text)
            .is_ok_and(|o| o.is_object() && matches_schema(&o, schema))
        {
            return Err(WorkerError::new(
                ErrorCode::InvalidModelOutput,
                format!(
                    "{}의 답이 비어 있거나 형식이 맞지 않습니다. 다시 시도해 주세요.",
                    self.label()
                ),
            ));
        }
        Ok(text)
    }

    pub fn usage(self, v: &Value) -> Value {
        let n = |v: &Value, k: &str| v[k].as_u64().unwrap_or(0);
        let u = &v["usage"];
        let g = &v["usageMetadata"];
        let (input, cached, output) = match self {
            Self::Claude => return u.clone(),
            Self::Deepseek => (
                n(u, "prompt_tokens"),
                n(u, "prompt_cache_hit_tokens"),
                n(u, "completion_tokens"),
            ),
            Self::Gemini => (
                n(g, "promptTokenCount"),
                n(g, "cachedContentTokenCount"),
                n(g, "candidatesTokenCount") + n(g, "thoughtsTokenCount"),
            ),
        };
        json!({"input_tokens":input.saturating_sub(cached),"cache_read_input_tokens":cached,"output_tokens":output})
    }
}

// JSON mode alone guarantees no field names or types. Check the subset used by
// the worker's schemas before a reply can enter the shared analysis pipeline or cache.
fn matches_schema(v: &Value, schema: &Value) -> bool {
    if schema["enum"]
        .as_array()
        .is_some_and(|values| !values.contains(v))
    {
        return false;
    }
    match schema["type"].as_str() {
        Some("object") => {
            v.is_object()
                && schema["required"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .all(|k| {
                        v.get(k)
                            .is_some_and(|field| matches_schema(field, &schema["properties"][k]))
                    })
        }
        Some("array") => v
            .as_array()
            .is_some_and(|a| a.iter().all(|item| matches_schema(item, &schema["items"]))),
        Some("string") => v.is_string(),
        Some("number") => v.is_number(),
        Some("boolean") => v.is_boolean(),
        _ => true,
    }
}
