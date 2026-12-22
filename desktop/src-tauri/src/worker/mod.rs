//! Analysis worker: audio, text, documents and images become proposal JSON.
//! Claude (default), Gemini or DeepSeek process text and images. Kordoc reads office
//! documents and DeepSeek PDFs locally. Speech is the phone's own
//! transcript or macOS speech recognition. Local models (whisper.cpp, Gemma via Ollama on
//! loopback) stay as an option, off by default. The desktop app and the `blackhole-worker`
//! CLI share this module.

pub mod ask;
pub mod claude;
pub mod provider;
pub mod config;
pub mod dates;
pub mod error;
pub mod extract;
pub mod inbox;
pub mod messenger;
pub mod notes;
pub mod pipeline;
pub mod proposal;
pub mod queue;
pub mod runners;
pub mod source;
pub mod speech;
