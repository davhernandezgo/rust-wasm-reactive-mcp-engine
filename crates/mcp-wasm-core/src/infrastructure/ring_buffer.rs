use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

pub const DEFAULT_RING_CAPACITY: usize = 256;

/// Fixed-size telemetry event emitted across the WASM <-> SolidJS boundary.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryFrame {
    pub seq: u64,
    pub timestamp_ms: u64,
    pub method: String,
    pub duration_us: u64,
    pub ok: bool,
    pub payload_bytes: usize,
}

/// Bounded ring buffer guaranteeing O(1) push and fixed memory footprint inside WASM.
#[derive(Debug, Clone)]
pub struct TelemetryRingBuffer {
    capacity: usize,
    next_seq: u64,
    buffer: VecDeque<TelemetryFrame>,
}

impl Default for TelemetryRingBuffer {
    fn default() -> Self {
        Self::new(DEFAULT_RING_CAPACITY)
    }
}

impl TelemetryRingBuffer {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            next_seq: 1,
            buffer: VecDeque::with_capacity(cap),
        }
    }

    pub fn push(
        &mut self,
        timestamp_ms: u64,
        method: impl Into<String>,
        duration_us: u64,
        ok: bool,
        payload_bytes: usize,
    ) -> TelemetryFrame {
        if self.buffer.len() == self.capacity {
            self.buffer.pop_front();
        }
        let frame = TelemetryFrame {
            seq: self.next_seq,
            timestamp_ms,
            method: method.into(),
            duration_us,
            ok,
            payload_bytes,
        };
        self.next_seq += 1;
        self.buffer.push_back(frame.clone());
        frame
    }

    pub fn drain_all(&mut self) -> Vec<TelemetryFrame> {
        self.buffer.drain(..).collect()
    }

    pub fn len(&self) -> usize {
        self.buffer.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buffer.is_empty()
    }
}
