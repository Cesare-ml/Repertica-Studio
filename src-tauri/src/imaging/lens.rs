use image::RgbImage;
use serde::{Deserialize, Serialize};

use super::bilinear;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum DistortionModel { Poly3, Poly5, Ptlens }

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct LensProfile {
    pub model: DistortionModel,
    pub coefficients: Vec<f64>,
    pub calibration_crop: f64,
    pub calibration_aspect: f64,
    pub camera_crop: f64,
}

impl LensProfile {
    pub(super) fn valid(&self) -> bool {
        let expected = match self.model { DistortionModel::Poly3 => 1, DistortionModel::Poly5 => 2, DistortionModel::Ptlens => 3 };
        self.coefficients.len() == expected
            && self.coefficients.iter().all(|coefficient| coefficient.is_finite() && coefficient.abs() <= 2.0)
            && self.calibration_crop.is_finite() && (0.1..=20.0).contains(&self.calibration_crop)
            && self.camera_crop.is_finite() && (0.1..=20.0).contains(&self.camera_crop)
            && self.camera_crop / self.calibration_crop >= 0.96
            && self.calibration_aspect.is_finite() && (1.0..=4.0).contains(&self.calibration_aspect)
            && (matches!(self.model, DistortionModel::Poly5) || 1.0 - self.coefficients.iter().sum::<f64>() > 0.1)
    }

    /// Radius is in the calibration's Hugin coordinates, independent of image size.
    fn factor(&self, radius: f64) -> f64 {
        match self.model {
            DistortionModel::Poly3 => {
                let k = self.coefficients[0];
                1.0 + k / (1.0 - k).powi(3) * radius.powi(2)
            }
            DistortionModel::Poly5 => 1.0 + self.coefficients[0] * radius.powi(2) + self.coefficients[1] * radius.powi(4),
            DistortionModel::Ptlens => {
                let [a, b, c] = [self.coefficients[0], self.coefficients[1], self.coefficients[2]];
                let d = 1.0 - a - b - c;
                1.0 + a / d.powi(4) * radius.powi(3) + b / d.powi(3) * radius.powi(2) + c / d.powi(2) * radius
            }
        }
    }
}

pub(super) fn correct_profile(image: &RgbImage, profile: &LensProfile) -> RgbImage {
    if profile.coefficients.iter().all(|coefficient| *coefficient == 0.0) { return image.clone(); }
    let (width, height) = image.dimensions();
    let center_x = f64::from(width) / 2.0;
    let center_y = f64::from(height) / 2.0;
    let pixel_radius = 2.0 * (profile.calibration_aspect.powi(2) + 1.0).sqrt()
        * profile.calibration_crop / profile.camera_crop / f64::from(width).hypot(f64::from(height));

    let inside = |scale: f64| {
        // Check the whole border so that lenses with complex radial curves also fit.
        (0..=32).all(|step| {
            let t = f64::from(step) / 32.0 * 2.0 - 1.0;
            [(center_x - 0.5, (center_y - 0.5) * t), ((center_x - 0.5) * t, center_y - 0.5)]
                .iter().all(|&(x, y)| {
                    let (dx, dy) = (x * scale, y * scale);
                    let factor = profile.factor(dx.hypot(dy) * pixel_radius);
                    factor.is_finite() && factor > 0.0
                        && (dx * factor).abs() <= center_x - 0.5 + 1e-8
                        && (dy * factor).abs() <= center_y - 0.5 + 1e-8
                })
        })
    };
    let mut scale = 1.0;
    if !inside(scale) {
        let (mut low, mut high) = (0.0, 1.0);
        for _ in 0..24 {
            let middle = (low + high) / 2.0;
            if inside(middle) { low = middle; } else { high = middle; }
        }
        scale = low;
    }

    RgbImage::from_fn(width, height, |x, y| {
        let dx = (f64::from(x) + 0.5 - center_x) * scale;
        let dy = (f64::from(y) + 0.5 - center_y) * scale;
        let factor = profile.factor(dx.hypot(dy) * pixel_radius);
        bilinear(image, center_x + dx * factor, center_y + dy * factor)
    })
}

/// Inverse radial mapping around the image centre. A positive correction straightens barrel distortion.
pub(super) fn correct(image: &RgbImage, distortion: f64) -> RgbImage {
    let (width, height) = image.dimensions();
    let center_x = f64::from(width) / 2.0;
    let center_y = f64::from(height) / 2.0;
    let inverse_radius_squared = 1.0 / (center_x * center_x + center_y * center_y);
    let coefficient = -0.28 * distortion;
    let scale = fill_scale(coefficient);

    RgbImage::from_fn(width, height, |x, y| {
        let dx = (f64::from(x) + 0.5 - center_x) * scale;
        let dy = (f64::from(y) + 0.5 - center_y) * scale;
        let factor = 1.0 + coefficient * (dx * dx + dy * dy) * inverse_radius_squared;
        bilinear(image, center_x + dx * factor, center_y + dy * factor)
    })
}

/// Fit the corners inside the source when the inverse mapping expands outward.
fn fill_scale(coefficient: f64) -> f64 {
    if coefficient <= 0.0 {
        return 1.0;
    }
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..24 {
        let scale = (high + low) / 2.0;
        if scale * (1.0 + coefficient * scale * scale) <= 1.0 {
            low = scale;
        } else {
            high = scale;
        }
    }
    low
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn calibrated_models_agree_and_sensor_crop_changes_the_correction() {
        let image = RgbImage::from_fn(81, 61, |x, y| Rgb([x as u8 * 2, y as u8 * 3, 80]));
        let profile = LensProfile {
            model: DistortionModel::Poly3, coefficients: vec![-0.08],
            calibration_crop: 1.0, calibration_aspect: 1.5, camera_crop: 1.0,
        };
        assert!(profile.valid());
        let poly3 = correct_profile(&image, &profile);
        let ptlens = correct_profile(&image, &LensProfile {
            model: DistortionModel::Ptlens, coefficients: vec![0.0, -0.08, 0.0], ..profile.clone()
        });
        assert_eq!(poly3, ptlens);
        assert_eq!(poly3[(40, 30)], image[(40, 30)]);
        let cropped_sensor = correct_profile(&image, &LensProfile { camera_crop: 1.6, ..profile.clone() });
        assert_ne!(poly3[(70, 10)], cropped_sensor[(70, 10)]);
        assert!(!LensProfile { camera_crop: 0.7, ..profile.clone() }.valid());
        assert!(!LensProfile { coefficients: vec![f64::NAN], ..profile }.valid());
    }

    #[test]
    fn correction_preserves_the_center_and_bends_both_ways_near_the_edges() {
        let image = RgbImage::from_fn(101, 101, |x, _| Rgb([2 * x as u8, 40, 35]));
        let barrel = correct(&image, 1.0);
        let pincushion = correct(&image, -1.0);
        for result in [&barrel, &pincushion] {
            assert_eq!(result.dimensions(), image.dimensions());
            assert_eq!(result[(50, 50)], image[(50, 50)]);
            assert_eq!(result[(100, 100)][1], 40); // no empty corners
        }
        assert!(barrel[(87, 5)][0] < barrel[(87, 50)][0]);
        assert!(pincushion[(87, 5)][0] > pincushion[(87, 50)][0]);
        let scale = fill_scale(0.28);
        assert!(scale < 1.0 && scale * (1.0 + 0.28 * scale * scale) <= 1.0);
    }
}
