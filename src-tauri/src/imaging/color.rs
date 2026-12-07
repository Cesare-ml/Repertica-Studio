use image::RgbImage;
use serde::{Deserialize, Serialize};

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];
const TONE_STEPS: usize = 1024;

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct ColorGrade {
    pub exposure: f32,
    pub contrast: f32,
    pub highlights: f32,
    pub shadows: f32,
    pub whites: f32,
    pub blacks: f32,
    pub temperature: f32,
    pub tint: f32,
    pub vibrance: f32,
    pub saturation: f32,
    pub mixer_version: u8,
    pub mixer: Vec<ColorMix>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum ColorBand {
    Red,
    Orange,
    Yellow,
    Green,
    Aqua,
    Blue,
    Purple,
    Magenta,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct ColorMix {
    band: ColorBand,
    hue: f32,
    saturation: f32,
    luminance: f32,
}

impl ColorGrade {
    pub(super) fn valid(&self) -> bool {
        let signed_unit = |value: f32| (-1.0..=1.0).contains(&value);
        let mut used = [false; 8];
        (-3.0..=3.0).contains(&self.exposure)
            && [
                self.contrast, self.highlights, self.shadows, self.whites, self.blacks,
                self.temperature, self.tint, self.vibrance, self.saturation,
            ].into_iter().all(signed_unit)
            && self.mixer_version <= 2
            && self.mixer.len() <= used.len()
            && self.mixer.iter().all(|mix| {
                let slot = &mut used[mix.band as usize];
                !std::mem::replace(slot, true)
                    && [mix.hue, mix.saturation, mix.luminance].into_iter().all(signed_unit)
            })
    }

    pub(super) fn apply(&self, image: &mut RgbImage) {
        if self == &Self::default() {
            return;
        }
        let linear_gains = self.white_balance();
        let exposure = 2.0_f32.powf(self.exposure);
        // Exposure and white balance operate on linear light. Lookups avoid transfer functions in the pixel loop.
        let channels: [[f32; 256]; 3] = std::array::from_fn(|channel| {
            std::array::from_fn(|value| {
                let linear = decode_srgb(value as f32 / 255.0);
                encode_srgb((linear * exposure * linear_gains[channel]).min(1.0))
            })
        });
        let tone: [f32; TONE_STEPS + 1] = std::array::from_fn(|index| self.tonal_curve(index as f32 / TONE_STEPS as f32));
        for pixel in image.pixels_mut() {
            let mut rgb = std::array::from_fn(|channel| channels[channel][pixel[channel] as usize]);
            let current = luma(rgb).clamp(0.0, 1.0);
            let position = current * TONE_STEPS as f32;
            let index = (position as usize).min(TONE_STEPS - 1);
            let target = tone[index] + (tone[index + 1] - tone[index]) * (position - index as f32);
            // Shift lightness toward white or black while keeping the channel relationships.
            if target < current {
                rgb = rgb.map(|value| value * target / current);
            } else if target > current {
                let fraction = (target - current) / (1.0 - current);
                rgb = rgb.map(|value| value + (1.0 - value) * fraction);
            }
            if !self.mixer.is_empty() {
                rgb = if self.mixer_version >= 2 { mix_colors(rgb, &self.mixer) } else { mix_colors_legacy(rgb, &self.mixer) };
            }
            let luminance = luma(rgb);
            let chroma = rgb.iter().copied().fold(f32::NEG_INFINITY, f32::max)
                - rgb.iter().copied().fold(f32::INFINITY, f32::min);
            let saturation = (1.0 + self.saturation) * (1.0 + self.vibrance * (1.0 - chroma).powi(2));
            for (output, value) in pixel.0.iter_mut().zip(rgb) {
                *output = ((luminance + (value - luminance) * saturation).clamp(0.0, 1.0) * 255.0).round() as u8;
            }
        }
    }

    fn white_balance(&self) -> [f32; 3] {
        let warm = 0.45 * self.temperature;
        let tint = 0.17 * self.tint;
        let gains = [warm + tint, -tint, -warm + tint].map(|stops| 2.0_f32.powf(stops));
        let brightness = luma(gains);
        gains.map(|gain| gain / brightness)
    }

    fn tonal_curve(&self, value: f32) -> f32 {
        let contrast = 0.22 * self.contrast * (2.0 * value - 1.0) * 4.0 * value * (1.0 - value);
        let black_mask = 1.0 - smoothstep(0.0, 0.35, value);
        let shadow_mask = smoothstep(0.0, 0.16, value) * (1.0 - smoothstep(0.2, 0.6, value));
        let highlight_mask = smoothstep(0.4, 0.8, value) * (1.0 - smoothstep(0.86, 1.0, value));
        let white_mask = smoothstep(0.65, 1.0, value);
        (value + contrast
            + 0.28 * move_toward_limit(value, self.blacks * black_mask)
            + 0.35 * move_toward_limit(value, self.shadows * shadow_mask)
            + 0.35 * move_toward_limit(value, self.highlights * highlight_mask)
            + 0.28 * move_toward_limit(value, self.whites * white_mask)).clamp(0.0, 1.0)
    }
}

fn luma(rgb: [f32; 3]) -> f32 {
    rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2]
}

fn decode_srgb(value: f32) -> f32 {
    if value <= 0.04045 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
}

fn encode_srgb(value: f32) -> f32 {
    if value <= 0.0031308 { 12.92 * value } else { 1.055 * value.powf(1.0 / 2.4) - 0.055 }
}

fn smoothstep(low: f32, high: f32, value: f32) -> f32 {
    let fraction = ((value - low) / (high - low)).clamp(0.0, 1.0);
    fraction * fraction * (3.0 - 2.0 * fraction)
}

fn move_toward_limit(value: f32, strength: f32) -> f32 {
    strength * if strength < 0.0 { value } else { 1.0 - value }
}

fn mix_colors_legacy(rgb: [f32; 3], mixer: &[ColorMix]) -> [f32; 3] {
    let [red, green, blue] = rgb;
    let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
    let chroma = max - min;
    if chroma <= 1e-6 {
        return rgb;
    }
    let lightness = (max + min) / 2.0;
    let saturation = chroma / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-6);
    let hue = if max == red {
        ((green - blue) / chroma).rem_euclid(6.0)
    } else if max == green {
        (blue - red) / chroma + 2.0
    } else {
        (red - green) / chroma + 4.0
    } * 60.0;
    // Overlapping hue bands keep adjacent colours continuous, including around red at 0/360 degrees.
    const BANDS: [(f32, f32); 8] = [
        (0.0, 34.0), (30.0, 28.0), (60.0, 36.0), (120.0, 60.0),
        (180.0, 44.0), (230.0, 52.0), (277.0, 40.0), (320.0, 42.0),
    ];
    let (mut h, mut s, mut l, mut total) = (0.0, 0.0, 0.0, 0.0);
    for mix in mixer {
        let (center, radius) = BANDS[mix.band as usize];
        let distance = ((hue - center + 180.0).rem_euclid(360.0) - 180.0).abs();
        let weight = 1.0 - smoothstep(0.0, radius, distance);
        h += weight * mix.hue;
        s += weight * mix.saturation;
        l += weight * mix.luminance;
        total += weight;
    }
    if total == 0.0 {
        return rgb;
    }
    let blend = total.max(1.0);
    let hue = (hue + 36.0 * h / blend).rem_euclid(360.0) / 60.0;
    let saturation = (saturation + move_toward_limit(saturation, s / blend)).clamp(0.0, 1.0);
    let lightness = (lightness + 0.45 * move_toward_limit(lightness, l / blend)).clamp(0.0, 1.0);
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let intermediate = chroma * (1.0 - (hue.rem_euclid(2.0) - 1.0).abs());
    let rgb = match hue as u8 {
        0 => [chroma, intermediate, 0.0],
        1 => [intermediate, chroma, 0.0],
        2 => [0.0, chroma, intermediate],
        3 => [0.0, intermediate, chroma],
        4 => [intermediate, 0.0, chroma],
        _ => [chroma, 0.0, intermediate],
    };
    rgb.map(|channel| channel + lightness - chroma / 2.0)
}

fn mix_colors(rgb: [f32; 3], mixer: &[ColorMix]) -> [f32; 3] {
    let [red, green, blue] = rgb;
    let (max, min) = (red.max(green).max(blue), red.min(green).min(blue));
    let chroma = max - min;
    if chroma <= 1e-6 { return rgb; }
    let lightness = (max + min) / 2.0;
    let saturation = chroma / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-6);
    let hue = if max == red { ((green - blue) / chroma).rem_euclid(6.0) }
        else if max == green { (blue - red) / chroma + 2.0 }
        else { (red - green) / chroma + 4.0 } * 60.0;
    const BANDS: [(f32, f32); 8] = [
        (0.0, 34.0), (30.0, 28.0), (60.0, 36.0), (120.0, 60.0),
        (180.0, 44.0), (240.0, 52.0), (277.0, 40.0), (320.0, 42.0),
    ];
    let (mut h, mut s, mut l, mut total) = (0.0, 0.0, 0.0, 0.0);
    for mix in mixer {
        let (center, radius) = BANDS[mix.band as usize];
        let distance = ((hue - center + 180.0).rem_euclid(360.0) - 180.0).abs();
        let weight = 1.0 - smoothstep(0.0, radius, distance);
        h += weight * mix.hue;
        s += weight * mix.saturation;
        l += weight * mix.luminance;
        total += weight;
    }
    if total == 0.0 { return rgb; }
    let blend = total.max(1.0);
    let hue = (hue + 36.0 * h / blend).rem_euclid(360.0) / 60.0;
    // Scale existing saturation so near-neutral pixels remain near-neutral.
    let saturation = (saturation * (1.0 + s / blend)).clamp(0.0, 1.0);
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let intermediate = chroma * (1.0 - (hue.rem_euclid(2.0) - 1.0).abs());
    let channels = match hue as u8 {
        0 => [chroma, intermediate, 0.0], 1 => [intermediate, chroma, 0.0],
        2 => [0.0, chroma, intermediate], 3 => [0.0, intermediate, chroma],
        4 => [intermediate, 0.0, chroma], _ => [chroma, 0.0, intermediate],
    }.map(|channel| channel + lightness - chroma / 2.0);
    let original_luma = luma(rgb);
    let desired_luma = (original_luma + 0.6 * move_toward_limit(original_luma, l / blend)).clamp(0.0, 1.0);
    let new_luma = luma(channels);
    let offsets = channels.map(|channel| channel - new_luma);
    let scale = offsets.iter().fold(1.0_f32, |scale, &offset| {
        let bound = if offset > 0.0 { (1.0 - desired_luma) / offset }
            else if offset < 0.0 { desired_luma / -offset } else { 1.0 };
        scale.min(bound)
    });
    offsets.map(|offset| (desired_luma + offset * scale).clamp(0.0, 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn tonal_controls_distinguish_shadows_highlights_black_and_white_points() {
        let original = RgbImage::from_fn(4, 1, |x, _| Rgb([[0, 0, 0], [56, 56, 56], [197, 197, 197], [255, 255, 255]][x as usize]));
        let mut shadows = original.clone();
        ColorGrade { shadows: 0.7, ..Default::default() }.apply(&mut shadows);
        assert!(shadows[(1, 0)][0] > original[(1, 0)][0]);
        assert_eq!(shadows[(2, 0)], original[(2, 0)]);
        assert_eq!(shadows[(0, 0)], original[(0, 0)]);

        let mut highlights = original.clone();
        ColorGrade { highlights: -0.75, ..Default::default() }.apply(&mut highlights);
        assert_eq!(highlights[(1, 0)], original[(1, 0)]);
        assert!(highlights[(2, 0)][0] < original[(2, 0)][0]);
        assert_eq!(highlights[(3, 0)], original[(3, 0)]);
        ColorGrade { blacks: 0.5, whites: -0.5, ..Default::default() }.apply(&mut highlights);
        assert!(highlights[(0, 0)][0] > 0);
        assert!(highlights[(3, 0)][0] < 255);
    }

    #[test]
    fn white_balance_and_targeted_color_mixer_adjust_independently() {
        let mut neutral = RgbImage::from_pixel(1, 1, Rgb([120, 120, 120]));
        ColorGrade { temperature: 0.8, ..Default::default() }.apply(&mut neutral);
        assert!(neutral[(0, 0)][0] > neutral[(0, 0)][1] && neutral[(0, 0)][1] > neutral[(0, 0)][2]);

        let mut colors = RgbImage::from_fn(2, 1, |x, _| if x == 0 { Rgb([200, 61, 61]) } else { Rgb([61, 61, 200]) });
        let red = ColorMix { band: ColorBand::Red, hue: 0.0, saturation: -1.0, luminance: 0.0 };
        ColorGrade { mixer: vec![red], ..Default::default() }.apply(&mut colors);
        let [r, g, b] = colors[(0, 0)].0;
        assert_eq!([r, g], [g, b]);
        assert_eq!(colors[(1, 0)], Rgb([61, 61, 200]));
        assert!(!ColorGrade { mixer: vec![red, red], ..Default::default() }.valid());
        assert!(!ColorGrade { exposure: 4.0, ..Default::default() }.valid());
    }

    #[test]
    fn mixer_keeps_neutral_colors_neutral_and_preserves_luminance() {
        let boost = ColorMix { band: ColorBand::Green, hue: 0.0, saturation: 1.0, luminance: 0.0 };
        let mut subtle = RgbImage::from_pixel(1, 1, Rgb([120, 122, 120]));
        ColorGrade { mixer_version: 2, mixer: vec![boost], ..Default::default() }.apply(&mut subtle);
        let [r, g, b] = subtle[(0, 0)].0;
        assert!(g.max(r).max(b) - g.min(r).min(b) <= 5);

        let red = ColorMix { band: ColorBand::Red, hue: 0.0, saturation: -1.0, luminance: 0.0 };
        let before = Rgb([200, 61, 61]);
        let mut photo = RgbImage::from_pixel(1, 1, before);
        ColorGrade { mixer_version: 2, mixer: vec![red], ..Default::default() }.apply(&mut photo);
        let after = photo[(0, 0)].0;
        assert_eq!(after[0], after[1]);
        assert_eq!(after[1], after[2]);
        let expected = 0.2126 * f32::from(before[0]) + 0.7152 * f32::from(before[1]) + 0.0722 * f32::from(before[2]);
        assert!((f32::from(after[0]) - expected).abs() < 1.5);

        let mut legacy = RgbImage::from_pixel(1, 1, before);
        ColorGrade { mixer: vec![red], ..Default::default() }.apply(&mut legacy);
        assert_ne!(legacy[(0, 0)], photo[(0, 0)]);
    }
}
