use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ArtworkTranslation {
    pub language: String,
    pub title: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkTextEdit {
    pub language: String,
    #[serde(default, deserialize_with = "optional_nullable")]
    pub subtitle: Option<Option<String>>,
    #[serde(default, deserialize_with = "optional_nullable")]
    pub poetic_text: Option<Option<String>>,
}

// Missing means “leave unchanged”; an explicitly supplied null clears the value.
fn optional_nullable<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Serialize)]
pub struct Artwork {
    pub is_sculpture: bool,
    pub id: String, pub code: String, pub title: String,
    pub title_en: Option<String>, pub description_en: Option<String>,
    pub original_language: Option<String>,
    pub technique_en: Option<String>, pub support_en: Option<String>,
    pub translations: Vec<ArtworkTranslation>,
    pub year: Option<String>, pub technique: Option<String>, pub support: Option<String>,
    pub width_cm: Option<f64>, pub height_cm: Option<f64>, pub depth_cm: Option<f64>,
    pub description: Option<String>, pub location: Option<String>, pub status: String,
    pub image_path: Option<String>, pub created_at: String, pub updated_at: String,
    /// The artist's signature is on the work.
    pub signed: bool,
    /// A final protective varnish has been applied.
    pub final_varnish: bool,
    pub varnish_finish: Option<String>,
    pub framed: bool,
    pub frame_details: ArtworkFrame,
    /// Coefficient used for this artwork instead of the artist's one (None: the artist's coefficient).
    pub artist_coefficient_override: Option<f64>,
    /// A price set by hand, which wins over any calculation (None: the price is calculated).
    pub fixed_price_cents: Option<i64>,
    /// Historical status from an imported source, separate from native sale records.
    pub source_status: Option<String>,
    pub local_status: Option<String>,
    /// Hours of work spent on the artwork.
    pub work_hours: Option<f64>,
    /// Value of one hour for this artwork instead of the studio's one.
    pub hourly_rate_override_cents: Option<i64>,
    /// `coefficient` or `time` when this artwork does not follow the studio's default method.
    pub price_method: Option<String>,
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct ArtworkFrame {
    pub height_cm: Option<f64>,
    pub width_cm: Option<f64>,
    pub depth_cm: Option<f64>,
    pub color: Option<String>,
    #[serde(default)]
    pub gilded: bool,
}

#[derive(Debug, Deserialize)]
pub struct ArtworkInput {
    /// Older callers omit the flag. Editing through them preserves the classification.
    #[serde(default)] pub is_sculpture: Option<bool>,
    pub id: Option<String>,
    /// Empty or missing = assigned automatically (new artwork) or unchanged (edit).
    #[serde(default)] pub code: Option<String>,
    pub title: String,
    #[serde(default, deserialize_with = "optional_nullable")] pub title_en: Option<Option<String>>,
    #[serde(default, deserialize_with = "optional_nullable")] pub description_en: Option<Option<String>>,
    #[serde(default, deserialize_with = "optional_nullable")] pub original_language: Option<Option<String>>,
    #[serde(default, deserialize_with = "optional_nullable")] pub technique_en: Option<Option<String>>,
    #[serde(default, deserialize_with = "optional_nullable")] pub support_en: Option<Option<String>>,
    #[serde(default)] pub translations: Option<Vec<ArtworkTranslation>>,
    #[serde(default)] pub text_edits: Vec<ArtworkTextEdit>,
    pub year: Option<String>, pub technique: Option<String>, pub support: Option<String>,
    pub width_cm: Option<f64>, pub height_cm: Option<f64>, pub depth_cm: Option<f64>,
    pub description: Option<String>, pub location: Option<String>, pub status: String,
    #[serde(default)] pub signed: bool,
    #[serde(default)] pub final_varnish: bool,
    #[serde(default, deserialize_with = "optional_nullable")] pub varnish_finish: Option<Option<String>>,
    #[serde(default)] pub framed: bool,
    pub frame_details: Option<ArtworkFrame>,
    #[serde(default)] pub artist_coefficient_override: Option<f64>,
    #[serde(default)] pub fixed_price_cents: Option<i64>,
    #[serde(default)] pub work_hours: Option<f64>,
    #[serde(default)] pub hourly_rate_override_cents: Option<i64>,
    #[serde(default)] pub price_method: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct Sale {
    pub id: String, pub artwork_id: String, pub collector_id: Option<String>, pub amount_cents: i64,
    pub currency: String, pub sold_at: String, pub notes: Option<String>,
    pub artwork_title: String, pub collector_name: Option<String>, pub created_at: String,
    pub current_sale: bool, pub imported_source_id: Option<String>, pub occurred_at: Option<String>,
    pub time_known: Option<bool>, pub payment_method: Option<String>, pub channel: Option<String>, pub campaign: Option<String>,
    pub tax_cents:i64, pub shipping_cents:i64,
}
#[derive(Debug, Deserialize)]
pub struct SaleInput {
    pub artwork_id: String, pub collector_id: String, pub amount_cents: i64,
    pub sold_at: String, pub notes: Option<String>,
    #[serde(default)] pub tax_cents: i64,
    #[serde(default)] pub shipping_cents: i64,
    #[serde(default)] pub payment: Option<crate::installments::PaymentInput>,
    #[serde(default)] pub payment_method:Option<String>,
    #[serde(default)] pub channel:Option<String>,
    #[serde(default)] pub campaign:Option<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Certificate {
    pub id: String, pub artwork_id: String, pub serial: String, pub issued_at: String,
    pub artist_name: String, pub collector_name: Option<String>, pub notes: Option<String>,
    pub snapshot_json: String, pub artwork_title: String, pub created_at: String,
    /// `it`, `en` or `bilingual`: the language of the printed declaration.
    pub language: String, pub issued_place: Option<String>,
    /// Name that signs the declaration (the artist's full name); None on certificates issued before it was recorded.
    pub declarant_name: Option<String>,
    pub imported_source_id: Option<String>,
    pub original_pdf_available: bool,
    pub public_verification: bool,
    pub imported_status: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct CertificateInput {
    pub artwork_id: String,
    /// Empty or missing: the artist name saved in the settings is used.
    #[serde(default)] pub artist_name: Option<String>,
    pub collector_name: Option<String>, pub notes: Option<String>,
    #[serde(default)] pub language: Option<String>,
    #[serde(default)] pub place: Option<String>,
    #[serde(default)] pub site_tenant_id: Option<String>,
    #[serde(default)] pub materials: Option<String>,
    #[serde(default)] pub artwork_type: Option<String>,
    #[serde(default)] pub signature_position: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct Overview {
    pub artworks: i64, pub collectors: i64, pub sales: i64,
    pub certificates: i64, pub revenue_cents: i64,
}

/// A sale registered together with a brand-new artwork.
#[derive(Debug, Deserialize)]
pub struct NewSaleInput {
    #[serde(default)] pub collector_id: Option<String>,
    /// Creates the collector in the same operation when no existing one is chosen.
    #[serde(default)] pub new_collector_name: Option<String>,
    pub amount_cents: i64, pub sold_at: String, pub notes: Option<String>,
    #[serde(default)] pub tax_cents: i64,
    #[serde(default)] pub shipping_cents: i64,
    #[serde(default)] pub payment: Option<crate::installments::PaymentInput>,
}
/// Everything needed to create an artwork in one step: record, photographs and sale.
#[derive(Debug, Deserialize)]
pub struct NewArtworkInput {
    pub artwork: ArtworkInput,
    /// Cover and gallery pictures: files from disk (optionally edited first) or library items.
    #[serde(default)] pub cover: Option<crate::media::PhotoSource>,
    #[serde(default)] pub gallery: Vec<crate::media::PhotoSource>,
    #[serde(default)] pub raw_path: Option<String>,
    #[serde(default)] pub sale: Option<NewSaleInput>,
}
