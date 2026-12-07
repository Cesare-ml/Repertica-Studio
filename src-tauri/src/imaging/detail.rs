use image::RgbImage;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct Sharpening {
    pub amount: f32,
    pub radius: f32,
    pub detail: f32,
    pub masking: f32,
}

impl Sharpening {
    pub(super) fn valid(self) -> bool {
        (0.0..=1.5).contains(&self.amount)
            && (0.5..=3.0).contains(&self.radius)
            && (0.0..=1.0).contains(&self.detail)
            && (0.0..=1.0).contains(&self.masking)
    }

    pub(super) fn apply(self, image: &mut RgbImage, resolution_scale: f32) {
        if self.amount == 0.0 {
            return;
        }

        let (width, height) = (image.width() as usize, image.height() as usize);
        // Keep only luminance and a rolling set of blurred rows, even at full resolution.
        let luma: Vec<u8> = image.pixels().map(|pixel| {
            let [r, g, b] = pixel.0.map(u16::from);
            ((54 * r + 183 * g + 19 * b + 128) >> 8) as u8
        }).collect();

        let sigma = (self.radius * resolution_scale).max(0.33);
        let extent = (3.0 * sigma).ceil() as usize;
        let mut kernel: Vec<f32> = (0..=2 * extent).map(|index| {
            let offset = index as f32 - extent as f32;
            (-offset * offset / (2.0 * sigma * sigma)).exp()
        }).collect();
        let sum: f32 = kernel.iter().sum();
        kernel.iter_mut().for_each(|weight| *weight /= sum);

        let pixel_row = |y: usize| &luma[y * width..(y + 1) * width];
        let mut rows: VecDeque<Vec<f32>> = (0..kernel.len()).map(|index| {
            let source_row = index.saturating_sub(extent).min(height - 1);
            let mut row = vec![0.0; width];
            blur_row(pixel_row(source_row), &mut row, &kernel, extent);
            row
        }).collect();

        for (y, rgb_row) in image.as_mut().chunks_exact_mut(width * 3).enumerate() {
            let center = pixel_row(y);
            let upper = pixel_row(y.saturating_sub(1));
            let lower = pixel_row((y + 1).min(height - 1));
            for (x, pixel) in rgb_row.chunks_exact_mut(3).enumerate() {
                let left = center[x.saturating_sub(1)];
                let right = center[(x + 1).min(width - 1)];
                let fine = f32::from(center[x])
                    - 0.25 * (f32::from(left) + f32::from(right) + f32::from(upper[x]) + f32::from(lower[x]));
                let soft: f32 = rows.iter().zip(&kernel).map(|(row, weight)| row[x] * weight).sum();
                let broad = f32::from(center[x]) - soft;
                let edge = f32::from(left.abs_diff(right).max(upper[x].abs_diff(lower[x]))) / 255.0;
                let mask_start = 0.23 * self.masking * self.masking;
                let ramp = ((edge - mask_start) / 0.07).clamp(0.0, 1.0);
                let weight = 1.0 - self.masking + self.masking * ramp * ramp * (3.0 - 2.0 * ramp);
                let delta = (self.amount * weight * (broad + 0.65 * self.detail * fine)).clamp(-48.0, 48.0);
                for channel in pixel {
                    *channel = (f32::from(*channel) + delta).round().clamp(0.0, 255.0) as u8;
                }
            }

            let next_row = (y + extent + 1).min(height - 1);
            if let Some(mut row) = rows.pop_front() {
                blur_row(pixel_row(next_row), &mut row, &kernel, extent);
                rows.push_back(row);
            }
        }
    }
}

fn blur_row(input: &[u8], output: &mut [f32], kernel: &[f32], extent: usize) {
    for (x, dest) in output.iter_mut().enumerate() {
        *dest = kernel.iter().enumerate().map(|(index, weight)| {
            let source = (x + index).saturating_sub(extent).min(input.len() - 1);
            f32::from(input[source]) * weight
        }).sum();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn sharpening_increases_edge_contrast_without_changing_flat_areas() {
        let baseline = RgbImage::from_fn(24, 4, |x, _| Rgb([if x < 12 { 75 } else { 185 }; 3]));
        let mut sharpened = baseline.clone();
        let settings = Sharpening { amount: 1.0, radius: 1.0, detail: 0.25, masking: 0.0 };
        settings.apply(&mut sharpened, 1.0);
        assert!(sharpened[(11, 0)][0] < baseline[(11, 0)][0]);
        assert!(sharpened[(12, 0)][0] > baseline[(12, 0)][0]);
        assert_eq!(sharpened[(2, 0)], baseline[(2, 0)]);
        let mut small_radius = baseline.clone();
        Sharpening { radius: 0.5, ..settings }.apply(&mut small_radius, 1.0);
        assert!(sharpened[(10, 0)][0] < small_radius[(10, 0)][0]);
    }

    #[test]
    fn the_edge_mask_suppresses_weak_texture_and_detail_controls_fine_edges() {
        let baseline = RgbImage::from_fn(36, 4, |x, _| Rgb([match x { 0..=11 => 80, 12..=23 => 100, _ => 210 }; 3]));
        let settings = Sharpening { amount: 1.0, radius: 1.0, detail: 1.0, masking: 0.0 };
        let mut unmasked = baseline.clone();
        settings.apply(&mut unmasked, 1.0);
        let mut masked = baseline.clone();
        Sharpening { masking: 1.0, ..settings }.apply(&mut masked, 1.0);
        assert_eq!(masked[(12, 0)], baseline[(12, 0)]);
        assert!(unmasked[(12, 0)][0] > masked[(12, 0)][0]);
        assert_eq!(masked[(24, 0)], unmasked[(24, 0)]);
        let mut no_detail = baseline.clone();
        Sharpening { detail: 0.0, ..settings }.apply(&mut no_detail, 1.0);
        assert!(no_detail[(12, 0)][0] < unmasked[(12, 0)][0]);
    }
}
