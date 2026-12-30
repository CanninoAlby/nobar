use std::collections::VecDeque;

use nobar_protocol::PlaybackState;
use serde::{Deserialize, Serialize};

pub const CLOCK_SAMPLE_WINDOW: usize = 8;
pub const DRIFT_DEADBAND_SECS: f64 = 0.30;
pub const DRIFT_HYSTERESIS_RESET_SECS: f64 = 0.12;
pub const DRIFT_HARD_SEEK_SECS: f64 = 2.00;
pub const SOFT_SPEED_FAST: f64 = 1.05;
pub const SOFT_SPEED_SLOW: f64 = 0.95;
pub const HARD_SEEK_COOLDOWN_MS: i64 = 1_500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ClockSample {
    rtt_ms: i64,
    offset_ms: i64,
}

#[derive(Debug, Clone)]
pub struct ClockEstimator {
    samples: VecDeque<ClockSample>,
    pub offset_ms: i64,
    pub rtt_ms: Option<u32>,
}

impl Default for ClockEstimator {
    fn default() -> Self {
        Self::new()
    }
}

impl ClockEstimator {
    pub fn new() -> Self {
        Self {
            samples: VecDeque::with_capacity(CLOCK_SAMPLE_WINDOW),
            offset_ms: 0,
            rtt_ms: None,
        }
    }

    pub fn record_pong(&mut self, client_sent_ms: i64, server_time_ms: i64, client_recv_ms: i64) {
        let rtt = (client_recv_ms - client_sent_ms).max(0);
        let estimated_midpoint = client_sent_ms + (rtt / 2);
        let offset = server_time_ms - estimated_midpoint;

        if self.samples.len() >= CLOCK_SAMPLE_WINDOW {
            self.samples.pop_front();
        }
        self.samples.push_back(ClockSample {
            rtt_ms: rtt,
            offset_ms: offset,
        });

        if let Some(best) = self.samples.iter().min_by_key(|s| s.rtt_ms) {
            self.offset_ms = best.offset_ms;
            self.rtt_ms = Some(best.rtt_ms.min(u32::MAX as i64) as u32);
        }
    }

    pub fn estimated_server_now_ms(&self, client_now_ms: i64) -> i64 {
        client_now_ms + self.offset_ms
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum DriftDecision {
    Hold,
    SetSpeed(f64),
    HardSeek { target_secs: f64 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTelemetry {
    pub rtt_ms: Option<u32>,
    pub clock_offset_ms: i64,
    pub drift_secs: f64,
    pub target_position_secs: f64,
    pub local_position_secs: f64,
    pub applied_speed: f64,
    pub mode: String,
}

#[derive(Debug, Clone)]
pub struct DriftController {
    last_hard_seek_ms: Option<i64>,
    current_speed: f64,
    in_soft_correction: bool,
}

impl Default for DriftController {
    fn default() -> Self {
        Self::new()
    }
}

impl DriftController {
    pub fn new() -> Self {
        Self {
            last_hard_seek_ms: None,
            current_speed: 1.0,
            in_soft_correction: false,
        }
    }

    pub fn reset(&mut self) {
        self.last_hard_seek_ms = None;
        self.current_speed = 1.0;
        self.in_soft_correction = false;
    }

    pub fn evaluate(
        &mut self,
        playback: &PlaybackState,
        server_now_ms: i64,
        client_now_ms: i64,
        local_pos_secs: f64,
        is_buffering: bool,
    ) -> (DriftDecision, SyncTelemetry) {
        let target_secs = playback.target_position_at(server_now_ms);
        let drift_secs = target_secs - local_pos_secs;
        let abs_drift = drift_secs.abs();

        if is_buffering || !playback.is_playing || playback.media.is_none() {
            let mode = if is_buffering {
                "buffering"
            } else if !playback.is_playing {
                "paused"
            } else {
                "idle"
            };
            let decision = if (self.current_speed - 1.0).abs() > 1e-3 {
                self.current_speed = 1.0;
                self.in_soft_correction = false;
                DriftDecision::SetSpeed(1.0)
            } else {
                DriftDecision::Hold
            };
            return (
                decision,
                SyncTelemetry {
                    rtt_ms: None,
                    clock_offset_ms: 0,
                    drift_secs,
                    target_position_secs: target_secs,
                    local_position_secs: local_pos_secs,
                    applied_speed: self.current_speed,
                    mode: mode.to_string(),
                },
            );
        }

        if abs_drift > DRIFT_HARD_SEEK_SECS {
            let cooldown_ok = self
                .last_hard_seek_ms
                .is_none_or(|t| client_now_ms - t >= HARD_SEEK_COOLDOWN_MS);
            if cooldown_ok {
                self.last_hard_seek_ms = Some(client_now_ms);
                self.current_speed = 1.0;
                self.in_soft_correction = false;
                return (
                    DriftDecision::HardSeek { target_secs },
                    SyncTelemetry {
                        rtt_ms: None,
                        clock_offset_ms: 0,
                        drift_secs,
                        target_position_secs: target_secs,
                        local_position_secs: local_pos_secs,
                        applied_speed: 1.0,
                        mode: "hard_seek".to_string(),
                    },
                );
            }
        }

        let decision = if self.in_soft_correction {
            if abs_drift < DRIFT_HYSTERESIS_RESET_SECS {
                self.in_soft_correction = false;
                self.current_speed = 1.0;
                DriftDecision::SetSpeed(1.0)
            } else {
                DriftDecision::Hold
            }
        } else if abs_drift >= DRIFT_DEADBAND_SECS {
            let speed = if drift_secs > 0.0 {
                SOFT_SPEED_FAST
            } else {
                SOFT_SPEED_SLOW
            };
            self.in_soft_correction = true;
            self.current_speed = speed;
            DriftDecision::SetSpeed(speed)
        } else {
            if (self.current_speed - 1.0).abs() > 1e-3 {
                self.current_speed = 1.0;
                DriftDecision::SetSpeed(1.0)
            } else {
                DriftDecision::Hold
            }
        };

        let mode = if self.in_soft_correction {
            if self.current_speed > 1.0 {
                "soft_catchup"
            } else {
                "soft_slowdown"
            }
        } else {
            "synced"
        };

        (
            decision,
            SyncTelemetry {
                rtt_ms: None,
                clock_offset_ms: 0,
                drift_secs,
                target_position_secs: target_secs,
                local_position_secs: local_pos_secs,
                applied_speed: self.current_speed,
                mode: mode.to_string(),
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nobar_protocol::{MediaItem, MediaSourceKind};

    fn playing_state(pos: f64, anchor_ms: i64) -> PlaybackState {
        PlaybackState {
            media: Some(MediaItem {
                id: "m1".to_string(),
                title: "Test".to_string(),
                kind: MediaSourceKind::Url,
                url: Some("https://example.com/a.mp4".to_string()),
                file_identity: None,
                added_by: "p1".to_string(),
                added_at_ms: 0,
            }),
            is_playing: true,
            position_secs: pos,
            anchor_server_time_ms: anchor_ms,
            revision: 1,
        }
    }

    #[test]
    fn clock_estimator_picks_lowest_rtt_sample() {
        let mut est = ClockEstimator::new();
        // High RTT noisy sample: server ahead by ~2000ms
        est.record_pong(1000, 3200, 1500);
        // Low RTT clean sample: server ahead by 500ms
        est.record_pong(2000, 2520, 2040);
        assert_eq!(est.rtt_ms, Some(40));
        assert_eq!(est.offset_ms, 500);
        assert_eq!(est.estimated_server_now_ms(10_000), 10_500);
    }

    #[test]
    fn drift_controller_covers_deadband_soft_speed_hysteresis_and_hard_seek() {
        let mut ctrl = DriftController::new();
        let state = playing_state(10.0, 10_000);

        // Small drift (<0.3s) holds at 1.0x
        let (d, tel) = ctrl.evaluate(&state, 10_000, 10_000, 9.85, false);
        assert_eq!(d, DriftDecision::Hold);
        assert_eq!(tel.mode, "synced");

        // Moderate lag (0.8s) speeds up to 1.05x
        let (d, tel) = ctrl.evaluate(&state, 10_000, 11_000, 9.2, false);
        assert_eq!(d, DriftDecision::SetSpeed(SOFT_SPEED_FAST));
        assert_eq!(tel.mode, "soft_catchup");

        // Drift reduced to 0.2s -> stays in soft correction due to hysteresis (<0.12s required)
        let (d, _) = ctrl.evaluate(&state, 10_000, 12_000, 9.8, false);
        assert_eq!(d, DriftDecision::Hold);

        // Drift below 0.12s -> resets speed to 1.0x
        let (d, tel) = ctrl.evaluate(&state, 10_000, 13_000, 9.95, false);
        assert_eq!(d, DriftDecision::SetSpeed(1.0));
        assert_eq!(tel.mode, "synced");

        // Large drift (>2.0s) triggers hard seek
        let (d, tel) = ctrl.evaluate(&state, 10_000, 14_000, 6.0, false);
        assert_eq!(d, DriftDecision::HardSeek { target_secs: 10.0 });
        assert_eq!(tel.mode, "hard_seek");

        // Inside cooldown (1.5s) -> does NOT hard seek again immediately
        let (d, _) = ctrl.evaluate(&state, 10_000, 14_500, 6.0, false);
        assert_ne!(d, DriftDecision::HardSeek { target_secs: 10.0 });

        // Buffering holds correction and resets speed
        let (d, tel) = ctrl.evaluate(&state, 10_000, 16_000, 5.0, true);
        assert_eq!(d, DriftDecision::SetSpeed(1.0));
        assert_eq!(tel.mode, "buffering");
    }
}
