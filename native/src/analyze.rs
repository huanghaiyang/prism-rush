//! 音频分析：lofty 读取标签/时长，symphonia 解码估算 BPM 与 160 段波形包络。
//! 任一环节失败都会优雅降级（默认 120 BPM + 伪随机波形），保证歌曲始终可玩。

use std::path::Path;

use lofty::prelude::*;
use lofty::probe::Probe;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub const WAVE_BUCKETS: usize = 160;

#[derive(Debug, Clone)]
pub struct Analysis {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: f64,
    pub bpm: f32,
    pub wave: Vec<u8>,
    /// 是否真正解码成功（否则为降级结果）。
    pub decoded: bool,
}

impl Default for Analysis {
    fn default() -> Self {
        Analysis {
            title: None,
            artist: None,
            album: None,
            duration: 0.0,
            bpm: 120.0,
            wave: Vec::new(),
            decoded: false,
        }
    }
}

/// 分析一个音频文件。不会 panic，不会返回 Err。
pub fn analyze_file(path: &Path) -> Analysis {
    let mut out = Analysis::default();
    let seed = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "prism".to_string());

    // 1) lofty：标签与时长
    if let Ok(probe) = Probe::open(path) {
        if let Ok(probe) = probe.guess_file_type() {
            if let Ok(tagged) = probe.read() {
                let props = tagged.properties();
                out.duration = props.duration().as_secs_f64();
                let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
                if let Some(tag) = tag {
                    out.title = tag.title().map(|s| clean_tag(&s));
                    out.artist = tag.artist().map(|s| clean_tag(&s));
                    out.album = tag.album().map(|s| clean_tag(&s));
                }
            }
        }
    }

    // 2) symphonia：解码前 90 秒，计算能量包络与细粒度波形
    match decode_features(path) {
        Some((flux, fps, fine, bucket_sec, decoded_secs)) => {
            if let Some(bpm) = estimate_bpm(&flux, fps) {
                out.bpm = (bpm * 10.0).round() / 10.0;
            }
            let wave = wave_from_fine(&fine, WAVE_BUCKETS);
            if wave.len() == WAVE_BUCKETS {
                out.wave = wave;
            }
            if out.duration <= 0.0 {
                out.duration = decoded_secs;
            }
            out.decoded = true;
            let _ = bucket_sec;
        }
        None => {
            out.decoded = false;
        }
    }

    if out.wave.len() != WAVE_BUCKETS {
        out.wave = fake_wave(&seed, WAVE_BUCKETS);
    }
    if out.bpm <= 0.0 || !out.bpm.is_finite() {
        out.bpm = 120.0;
    }
    if !(50.0..=220.0).contains(&out.bpm) {
        out.bpm = out.bpm.clamp(50.0, 220.0);
    }
    out
}

fn clean_tag(s: &str) -> String {
    s.trim().trim_matches('\u{0}').trim().to_string()
}

/// 解码音频（最多 90 秒），返回 (每帧 RMS 序列, 帧率, 0.25s 峰值桶, 桶宽秒, 已解码时长秒)。
fn decode_features(path: &Path) -> Option<(Vec<f32>, f32, Vec<f32>, f32, f64)> {
    let file = std::fs::File::open(path).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let format_opts = FormatOptions { enable_gapless: true, ..Default::default() };
    let meta_opts = MetadataOptions::default();
    let mut probed = symphonia::default::get_probe().format(&hint, mss, &format_opts, &meta_opts).ok()?;
    let track = probed.format.default_track()?.clone();
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .ok()?;

    let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100).clamp(8_000, 192_000) as usize;
    // ~100 帧/秒 的能量包络帧率，BPM 插值分辨率足够
    let hop = (sample_rate / 100).max(64);
    let max_frames = sample_rate * 90;
    let bucket_sec = 0.25f32;

    let mut flux: Vec<f32> = Vec::with_capacity(9_000);
    let mut fine: Vec<f32> = Vec::with_capacity(400);
    let mut acc_sq = 0.0f32;
    let mut acc_n = 0usize;
    let mut frames_seen = 0usize;
    let mut last_bucket = 0usize;

    'decode: loop {
        if frames_seen >= max_frames {
            break;
        }
        let packet = match probed.format.next_packet() {
            Ok(p) => p,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymError::DecodeError(_)) => continue,
            Err(_) => break,
        };
        let spec = *decoded.spec();
        let channels = spec.channels.count().max(1);
        let cap = decoded.capacity() as u64;
        if cap == 0 {
            continue;
        }
        let mut buf = SampleBuffer::<f32>::new(cap, spec);
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();
        for frame in samples.chunks_exact(channels) {
            let mut sum = 0.0f32;
            for &v in frame {
                sum += v;
            }
            let mono = sum / channels as f32;
            acc_sq += mono * mono;
            acc_n += 1;
            let bi = ((frames_seen as f32 / sample_rate as f32) / bucket_sec) as usize;
            if bi >= fine.len() {
                fine.resize(bi + 1, 0.0);
            }
            let a = mono.abs();
            if a > fine[bi] {
                fine[bi] = a;
            }
            if bi != last_bucket {
                last_bucket = bi;
            }
            frames_seen += 1;
            if acc_n >= hop {
                let rms = (acc_sq / acc_n as f32).sqrt();
                flux.push(rms);
                acc_sq = 0.0;
                acc_n = 0;
                if frames_seen >= max_frames {
                    break 'decode;
                }
            }
        }
    }

    if frames_seen < sample_rate / 2 {
        return None; // 解码出的有效音频不足 0.5 秒
    }
    // 尾部不足一帧的能量也并入
    if acc_n > hop / 3 {
        flux.push((acc_sq / acc_n as f32).sqrt());
    }
    let fps = sample_rate as f32 / hop as f32;
    Some((flux, fps, fine, bucket_sec, frames_seen as f64 / sample_rate as f64))
}

/// 用能量包络的 onset 自相关估算 BPM，结果折叠到 85~180。
pub fn estimate_bpm(flux: &[f32], fps: f32) -> Option<f32> {
    let n = flux.len();
    if n < (fps * 5.0) as usize || fps <= 1.0 {
        return None;
    }
    // onset 强度：RMS 的一阶正差分
    let mut env = vec![0.0f32; n];
    let mut prev = 0.0f32;
    for i in 0..n {
        let d = flux[i] - prev;
        env[i] = if d > 0.0 { d } else { 0.0 };
        prev = flux[i];
    }
    // 减去约 ±1 秒的局部均值，抑制持续响度带来的直流分量
    let w = (fps as usize).max(4);
    let mut prefix = vec![0.0f64; n + 1];
    for i in 0..n {
        prefix[i + 1] = prefix[i] + env[i] as f64;
    }
    for i in 0..n {
        let a = i.saturating_sub(w);
        let b = (i + w + 1).min(n);
        let mean_local = ((prefix[b] - prefix[a]) / (b - a).max(1) as f64) as f32;
        env[i] = (env[i] - mean_local).max(0.0);
    }
    let energy: f32 = env.iter().sum();
    if energy < 1e-3 {
        return None;
    }
    // 高通过后的 env 可能几乎全零（例如纯正弦无节拍），检测最大峰值
    let peak = env.iter().cloned().fold(0.0f32, f32::max);
    if peak < 1e-4 {
        return None;
    }

    let lag_min = ((fps * 60.0 / 200.0).floor() as usize).max(2);
    let lag_max = ((fps * 60.0 / 60.0).ceil() as usize).min(n / 2);
    if lag_max <= lag_min + 2 {
        return None;
    }

    let mut scores = vec![0.0f32; lag_max + 2];
    for lag in lag_min..=lag_max {
        let mut s = 0.0f32;
        for i in lag..n {
            s += env[i] * env[i - lag];
        }
        scores[lag] = s / (n - lag) as f32;
    }

    // 谐波增强 + 以 128 BPM 为中心的对数高斯先验
    let mut best_lag = lag_min;
    let mut best_score = f32::MIN;
    for lag in lag_min..=lag_max {
        let mut sc = scores[lag];
        if lag * 2 <= lag_max {
            sc += 0.5 * scores[lag * 2];
        }
        if lag / 2 >= lag_min {
            sc += 0.25 * scores[lag / 2];
        }
        let bpm = 60.0 * fps / lag as f32;
        let prior = (-0.5 * ((bpm - 128.0) / 46.0).powi(2)).exp();
        let sc = sc * (0.55 + 0.45 * prior);
        if sc > best_score {
            best_score = sc;
            best_lag = lag;
        }
    }

    // 抛物线插值细化
    let mut lag = best_lag as f32;
    if best_lag > lag_min && best_lag < lag_max {
        let (a, b, c) = (scores[best_lag - 1], scores[best_lag], scores[best_lag + 1]);
        let denom = a - 2.0 * b + c;
        if denom.abs() > 1e-12 {
            let delta = 0.5 * (a - c) / denom;
            if delta.abs() <= 1.0 {
                lag += delta;
            }
        }
    }
    if lag <= 0.0 {
        return None;
    }
    let mut bpm = 60.0 * fps / lag;
    while bpm < 85.0 {
        bpm *= 2.0;
    }
    while bpm > 180.0 {
        bpm /= 2.0;
    }
    if bpm.is_finite() { Some(bpm) } else { None }
}

/// 把 0.25s 细粒度峰值桶重采样成 `n` 段 0..100 的波形包络。
fn wave_from_fine(fine: &[f32], n: usize) -> Vec<u8> {
    if fine.is_empty() || n == 0 {
        return Vec::new();
    }
    let max = fine.iter().cloned().fold(0.0f32, f32::max);
    if max <= 1e-6 {
        return Vec::new();
    }
    let len = fine.len();
    let mut out = vec![0u8; n];
    for (i, slot) in out.iter_mut().enumerate() {
        let a = i * len / n;
        let b = (((i + 1) * len + n - 1) / n).max(a + 1).min(len);
        let mut peak = 0.0f32;
        for &v in &fine[a..b] {
            if v > peak {
                peak = v;
            }
        }
        let norm = (peak / max).clamp(0.0, 1.0);
        // 0.6 次幂让小音量段落也可见，再做 8..100 的映射
        let v = 8.0 + norm.powf(0.6) * 92.0;
        *slot = v.round().clamp(0.0, 100.0) as u8;
    }
    out
}

/// 确定性伪随机波形（同名文件每次结果一致），与前端 fakeWave 风格类似。
pub fn fake_wave(seed: &str, n: usize) -> Vec<u8> {
    let mut h: u32 = 2166136261;
    for b in seed.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        h ^= h << 13;
        h ^= h >> 17;
        h ^= h << 5;
        let env = 0.45 + 0.55 * (((i as f32 / n as f32) * std::f32::consts::TAU).sin()).abs();
        let v = (15.0 + ((h % 1000) as f32 / 1000.0) * 70.0) * env;
        out.push(v.round().clamp(0.0, 100.0) as u8);
    }
    out
}

/// 从文件名生成稳定 id：`u-<slug>-<hash8>`。
pub fn make_user_id(file_name: &str, salt: u64) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "track".to_string());
    let mut slug: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let slug: String = slug.chars().take(24).collect();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in file_name.as_bytes().iter().chain(salt.to_le_bytes().iter()) {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    let hash = format!("{:08x}", (h ^ (h >> 32)) as u32);
    if slug.is_empty() {
        format!("u-{hash}")
    } else {
        format!("u-{slug}-{hash}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_wave_is_deterministic_and_bounded() {
        let a = fake_wave("hello.wav", 160);
        let b = fake_wave("hello.wav", 160);
        assert_eq!(a, b);
        assert_eq!(a.len(), 160);
        assert!(a.iter().all(|&v| v <= 100));
    }

    #[test]
    fn bpm_of_synthetic_kick_at_140() {
        // 140 BPM 的脉冲包络，帧率 100
        let fps = 100.0f32;
        let period = fps * 60.0 / 140.0;
        let n = 2000;
        let mut flux = vec![0.0f32; n];
        let mut t = 0.0f32;
        while (t as usize) < n {
            flux[t as usize] = 1.0;
            t += period;
        }
        let bpm = estimate_bpm(&flux, fps).unwrap();
        assert!((bpm - 140.0).abs() < 2.5, "bpm={bpm}");
    }
}