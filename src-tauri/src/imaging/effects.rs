use std::collections::VecDeque;

use image::RgbImage;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct PhotoEffects {
    pub texture: f32,
    pub clarity: f32,
    pub dehaze: f32,
    pub noise: f32,
    pub moire: f32,
}

impl PhotoEffects {
    pub(super) fn valid(self) -> bool {
        [self.texture, self.clarity, self.dehaze].into_iter().all(|v| (-1.0..=1.0).contains(&v))
            && [self.noise, self.moire].into_iter().all(|v| (0.0..=1.0).contains(&v))
    }

    pub(super) fn apply(self, image: &mut RgbImage, resolution_scale: f32) {
        if self == Self::default() || image.width() == 0 || image.height() == 0 { return; }
        let (width, height) = (image.width() as usize, image.height() as usize);
        let luma: Vec<u8> = image.pixels().map(|pixel| {
            let [r, g, b] = pixel.0.map(u16::from);
            ((54 * r + 183 * g + 19 * b + 128) >> 8) as u8
        }).collect();
        let mut texture = (self.texture != 0.0).then(|| BlurredRows::new(&luma, width, height, (1.4 * resolution_scale).max(0.45)));
        let mut clarity = (self.clarity != 0.0).then(|| BlurredRows::new(&luma, width, height, (8.0 * resolution_scale).max(0.7)));
        let atmosphere = if self.dehaze != 0.0 {
            let mut histogram = [0usize; 256];
            for value in &luma { histogram[*value as usize] += 1; }
            let mut count = 0;
            let threshold = luma.len().div_ceil(100);
            (0..256).rev().find(|&level| { count += histogram[level]; count >= threshold }).unwrap_or(255).max(166) as f32
        } else { 255.0 };

        // Keep only three original RGB rows for edge-aware chroma smoothing.
        let row_bytes = width * 3;
        let mut rows: VecDeque<Vec<u8>> = [0, 0, 1.min(height - 1)].into_iter().map(|y| {
            image.as_raw()[y * row_bytes..(y + 1) * row_bytes].to_vec()
        }).collect();
        for y in 0..height {
            let output = &mut image.as_mut()[y * row_bytes..(y + 1) * row_bytes];
            for x in 0..width {
                let center = f32::from(luma[y * width + x]);
                let mut delta = 0.0;
                if let Some(blur) = &texture { delta += self.texture * 0.8 * (center - blur.at(x)); }
                if let Some(blur) = &clarity { delta += self.clarity * 0.85 * (center - blur.at(x)); }

                let mut mean_luma = 0.0;
                let mut mean_chroma = [0.0; 3];
                let mut weight_sum = 0.0;
                if self.noise > 0.0 || self.moire > 0.0 {
                    for (dy, row) in rows.iter().enumerate() {
                        let yy = (y + dy).saturating_sub(1).min(height - 1);
                        for dx in 0..3 {
                            let xx = (x + dx).saturating_sub(1).min(width - 1);
                            let neighbor = f32::from(luma[yy * width + xx]);
                            let range = (1.0 - (center - neighbor).abs() / 32.0).max(0.0);
                            let spatial = if dx == 1 && dy == 1 { 2.0 } else { 1.0 };
                            let weight = range * range * spatial;
                            mean_luma += neighbor * weight;
                            if self.moire > 0.0 {
                                for channel in 0..3 { mean_chroma[channel] += (f32::from(row[xx * 3 + channel]) - neighbor) * weight; }
                            }
                            weight_sum += weight;
                        }
                    }
                    if weight_sum > 0.0 {
                        delta += self.noise * (mean_luma / weight_sum - center);
                    }
                }
                for channel in 0..3 {
                    let original = f32::from(rows[1][x * 3 + channel]);
                    let chroma = if self.moire > 0.0 && weight_sum > 0.0 {
                        self.moire * (mean_chroma[channel] / weight_sum - (original - center))
                    } else { 0.0 };
                    let mut value = original + delta + chroma;
                    if self.dehaze > 0.0 {
                        let transmission = 1.0 - 0.22 * self.dehaze;
                        value = (value - (1.0 - transmission) * atmosphere) / transmission;
                    } else if self.dehaze < 0.0 {
                        let haze = -0.22 * self.dehaze;
                        value = value * (1.0 - haze) + atmosphere * haze;
                    }
                    output[x * 3 + channel] = value.round().clamp(0.0, 255.0) as u8;
                }
            }
            if let Some(blur) = &mut texture { blur.advance(&luma, width, height, y); }
            if let Some(blur) = &mut clarity { blur.advance(&luma, width, height, y); }
            if y + 1 < height {
                rows.pop_front();
                let next = (y + 2).min(height - 1);
                rows.push_back(image.as_raw()[next * row_bytes..(next + 1) * row_bytes].to_vec());
            }
        }
    }
}

struct BlurredRows { extent: usize, rows: VecDeque<Vec<f32>>, sums: Vec<f32> }

impl BlurredRows {
    fn new(luma: &[u8], width: usize, height: usize, sigma: f32) -> Self {
        let extent = (1.7 * sigma).ceil() as usize;
        let rows: VecDeque<Vec<f32>> = (0..=2 * extent).map(|index| {
            let y = index.saturating_sub(extent).min(height - 1);
            let mut row = vec![0.0; width];
            blur_row(&luma[y * width..(y + 1) * width], &mut row, extent);
            row
        }).collect();
        let mut sums = vec![0.0; width];
        for row in &rows { for (sum, value) in sums.iter_mut().zip(row) { *sum += value; } }
        Self { extent, rows, sums }
    }

    fn at(&self, x: usize) -> f32 {
        self.sums[x] / self.rows.len() as f32
    }

    fn advance(&mut self, luma: &[u8], width: usize, height: usize, y: usize) {
        let next = (y + self.extent + 1).min(height - 1);
        if let Some(mut row) = self.rows.pop_front() {
            for (sum, value) in self.sums.iter_mut().zip(&row) { *sum -= value; }
            blur_row(&luma[next * width..(next + 1) * width], &mut row, self.extent);
            for (sum, value) in self.sums.iter_mut().zip(&row) { *sum += value; }
            self.rows.push_back(row);
        }
    }
}

fn blur_row(input: &[u8], output: &mut [f32], extent: usize) {
    let last = input.len() - 1;
    let mut sum: u32 = (0..=2 * extent).map(|index| u32::from(input[index.saturating_sub(extent).min(last)])).sum();
    let divisor = (2 * extent + 1) as f32;
    for (x, value) in output.iter_mut().enumerate() {
        *value = sum as f32 / divisor;
        sum -= u32::from(input[x.saturating_sub(extent)]);
        sum += u32::from(input[(x + extent + 1).min(last)]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn effects_change_the_expected_details_and_preserve_a_neutral_setting() {
        let original = RgbImage::from_fn(24, 12, |x, _| Rgb([if x < 12 { 80 } else { 160 }; 3]));
        let mut neutral = original.clone();
        PhotoEffects::default().apply(&mut neutral, 1.0);
        assert_eq!(neutral, original);
        for settings in [PhotoEffects { texture: 1.0, ..Default::default() }, PhotoEffects { clarity: 1.0, ..Default::default() }] {
            let mut changed = original.clone();
            settings.apply(&mut changed, 1.0);
            assert!(changed[(11, 5)][0] < original[(11, 5)][0]);
            assert!(changed[(12, 5)][0] > original[(12, 5)][0]);
        }
        let mut haze = original.clone();
        PhotoEffects { dehaze: 1.0, ..Default::default() }.apply(&mut haze, 1.0);
        assert!(haze[(4, 5)][0] < original[(4, 5)][0]);
    }

    #[test]
    fn noise_and_moire_smooth_isolated_artifacts() {
        let mut noisy = RgbImage::from_pixel(9, 9, Rgb([100, 100, 100]));
        noisy[(4, 4)] = Rgb([112, 112, 112]);
        PhotoEffects { noise: 1.0, ..Default::default() }.apply(&mut noisy, 1.0);
        assert!(noisy[(4, 4)][0] < 112);
        let mut color = RgbImage::from_pixel(9, 9, Rgb([100, 100, 100]));
        color[(4, 4)] = Rgb([124, 94, 94]);
        PhotoEffects { moire: 1.0, ..Default::default() }.apply(&mut color, 1.0);
        assert!(color[(4, 4)][0] - color[(4, 4)][1] < 30);
    }
}
