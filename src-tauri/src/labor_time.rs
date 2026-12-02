//! Working time in the price of an artwork: hours spent, the value of one hour (studio-wide, with an
//! optional value for a single artwork) and the method that pre-calculates the price.
//!
//! The columns are added on every open when missing and `PRAGMA user_version` is left alone: they are
//! optional or defaulted, so an archive stays readable by builds that do not know them, and they do not
//! depend on the position of any numbered migration.
use rusqlite::Connection;

/// `(table, column, definition)` of every column this feature owns.
const COLUMNS: [(&str, &str, &str); 6] = [
    ("artworks", "work_hours",
        "REAL CHECK(work_hours IS NULL OR (work_hours > 0 AND work_hours <= 100000))"),
    ("artworks", "hourly_rate_override_cents",
        "INTEGER CHECK(hourly_rate_override_cents IS NULL OR (hourly_rate_override_cents > 0 AND hourly_rate_override_cents <= 100000000))"),
    ("artworks", "price_method",
        "TEXT CHECK(price_method IS NULL OR price_method IN ('coefficient','time'))"),
    ("studio_settings", "hourly_rate_cents",
        "INTEGER NOT NULL DEFAULT 0 CHECK(hourly_rate_cents >= 0 AND hourly_rate_cents <= 100000000)"),
    ("studio_settings", "price_method",
        "TEXT NOT NULL DEFAULT 'coefficient' CHECK(price_method IN ('coefficient','time'))"),
    ("studio_settings", "labor_time_enabled",
        "INTEGER NOT NULL DEFAULT 1 CHECK(labor_time_enabled IN (0,1))"),
];

pub const MAX_HOURS: f64 = 100_000.0;
pub const MAX_HOURLY_RATE_CENTS: i64 = 100_000_000;
pub const METHOD_COEFFICIENT: &str = "coefficient";
pub const METHOD_TIME: &str = "time";

fn missing(conn: &Connection) -> rusqlite::Result<Vec<(&'static str, &'static str, &'static str)>> {
    let mut found = Vec::new();
    for column in COLUMNS {
        let present: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [column.0, column.1], |r| r.get(0))?;
        if !present { found.push(column); }
    }
    Ok(found)
}

/// Whether the archive already has every column (a read-only connection cannot add them).
pub fn has_columns(conn: &Connection) -> rusqlite::Result<bool> {
    Ok(missing(conn)?.is_empty())
}

/// Add the missing columns, all or none.
pub fn ensure_columns(conn: &Connection) -> rusqlite::Result<()> {
    let absent = missing(conn)?;
    if absent.is_empty() { return Ok(()); }
    let transaction = conn.unchecked_transaction()?;
    for (table, column, definition) in absent {
        transaction.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} {definition};"))?;
    }
    transaction.commit()
}

/// Everything the price of one artwork depends on.
#[derive(Clone, Debug)]
pub struct PriceInput<'a> {
    pub width_cm: Option<f64>,
    pub height_cm: Option<f64>,
    pub rate_cm2_cents: i64,
    pub artist_coefficient: f64,
    pub own_coefficient: Option<f64>,
    pub fixed_price_cents: Option<i64>,
    pub work_hours: Option<f64>,
    pub hourly_rate_override_cents: Option<i64>,
    /// Method chosen for this artwork (None: the studio's default).
    pub method: Option<&'a str>,
    /// Value of one hour in the studio settings (0: not set).
    pub hourly_rate_cents: i64,
    pub default_method: &'a str,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum PriceSource { Fixed, OwnCoefficient, ArtistCoefficient, WorkTime }

impl PriceSource {
    pub fn code(self) -> &'static str {
        match self {
            PriceSource::Fixed => "fixed_price",
            PriceSource::OwnCoefficient => "own_coefficient",
            PriceSource::ArtistCoefficient => "artist_coefficient",
            PriceSource::WorkTime => "work_time",
        }
    }
}

fn valid_hours(hours: f64) -> bool { hours.is_finite() && hours > 0.0 && hours <= MAX_HOURS }

/// Hours × value of one hour, or None when either is invalid or the total is absurd.
pub fn time_price_cents(hours: f64, hourly_rate_cents: i64) -> Option<i64> {
    if !valid_hours(hours) || !(1..=MAX_HOURLY_RATE_CENTS).contains(&hourly_rate_cents) { return None; }
    let cents = hours * hourly_rate_cents as f64;
    (cents.is_finite() && cents <= 100_000_000_000.0).then(|| cents.round() as i64)
}

/// What each hour is worth at a price set by hand.
pub fn value_per_hour_cents(price_cents: i64, hours: f64) -> Option<i64> {
    if !(0..=100_000_000_000).contains(&price_cents) || !valid_hours(hours) { return None; }
    let cents = (price_cents as f64 / hours).round();
    // Keep the exact same representable integer range as the TypeScript client.
    // In particular, do not saturate an out-of-range float to i64::MAX.
    (cents.is_finite() && cents <= 9_007_199_254_740_991.0).then(|| cents as i64)
}

/// Price of an artwork. A price set by hand wins, then the artwork's own coefficient, then the method
/// chosen for the artwork or the studio's default. An artwork that only follows a "work time" default
/// but has no hours (or no value per hour) keeps its coefficient price, so changing the default never
/// blanks an existing archive. Mirrors `priceOf` in the interface.
pub fn price(input: &PriceInput<'_>) -> (Option<i64>, PriceSource) {
    let by_coefficient = || crate::finance::price_cents(input.width_cm, input.height_cm, input.rate_cm2_cents,
        input.artist_coefficient, input.own_coefficient, input.fixed_price_cents);
    if input.fixed_price_cents.is_some() { return (by_coefficient(), PriceSource::Fixed); }
    if input.own_coefficient.is_some() { return (by_coefficient(), PriceSource::OwnCoefficient); }
    if input.method.unwrap_or(input.default_method) != METHOD_TIME {
        return (by_coefficient(), PriceSource::ArtistCoefficient);
    }
    let rate = input.hourly_rate_override_cents
        .or_else(|| (input.hourly_rate_cents != 0).then_some(input.hourly_rate_cents));
    match (input.work_hours, rate) {
        (Some(hours), Some(rate)) => (time_price_cents(hours, rate), PriceSource::WorkTime),
        _ if input.method.is_some() => (None, PriceSource::WorkTime),
        _ => (by_coefficient(), PriceSource::ArtistCoefficient),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> PriceInput<'static> {
        PriceInput {
            width_cm: Some(30.0), height_cm: Some(40.0), rate_cm2_cents: 16, artist_coefficient: 1.0,
            own_coefficient: None, fixed_price_cents: None, work_hours: Some(10.0),
            hourly_rate_override_cents: None, method: None, hourly_rate_cents: 2_500,
            default_method: METHOD_COEFFICIENT,
        }
    }

    #[test]
    fn the_studio_default_and_the_artwork_choose_the_method() {
        // Same fixtures as tests/labor-time.test.mjs.
        assert_eq!(price(&input()), (Some(19_200), PriceSource::ArtistCoefficient));
        assert_eq!(price(&PriceInput { default_method: METHOD_TIME, ..input() }), (Some(25_000), PriceSource::WorkTime));
        assert_eq!(price(&PriceInput { method: Some(METHOD_TIME), ..input() }), (Some(25_000), PriceSource::WorkTime));
        assert_eq!(price(&PriceInput { method: Some(METHOD_COEFFICIENT), default_method: METHOD_TIME, ..input() }),
            (Some(19_200), PriceSource::ArtistCoefficient));
        assert_eq!(price(&PriceInput { method: Some(METHOD_TIME), hourly_rate_override_cents: Some(4_000), ..input() }),
            (Some(40_000), PriceSource::WorkTime));
        assert_eq!(price(&PriceInput { default_method: METHOD_TIME, work_hours: Some(2.5), ..input() }),
            (Some(6_250), PriceSource::WorkTime));
    }

    #[test]
    fn a_fixed_price_or_an_own_coefficient_is_never_replaced_by_the_time_default() {
        let time = PriceInput { default_method: METHOD_TIME, ..input() };
        assert_eq!(price(&PriceInput { fixed_price_cents: Some(90_000), ..time.clone() }), (Some(90_000), PriceSource::Fixed));
        assert_eq!(price(&PriceInput { own_coefficient: Some(1.5), ..time }), (Some(28_800), PriceSource::OwnCoefficient));
    }

    #[test]
    fn missing_hours_keep_the_coefficient_price_only_when_following_the_default() {
        let time = PriceInput { default_method: METHOD_TIME, work_hours: None, ..input() };
        assert_eq!(price(&time), (Some(19_200), PriceSource::ArtistCoefficient));
        assert_eq!(price(&PriceInput { work_hours: Some(10.0), hourly_rate_cents: 0, ..time.clone() }),
            (Some(19_200), PriceSource::ArtistCoefficient));
        assert_eq!(price(&PriceInput { method: Some(METHOD_TIME), ..time.clone() }), (None, PriceSource::WorkTime));
        // Damaged imported values show no price instead of a plausible one.
        for hours in [0.0, -1.0, f64::NAN, f64::INFINITY, 100_000.1] {
            assert_eq!(price(&PriceInput { work_hours: Some(hours), ..time.clone() }), (None, PriceSource::WorkTime), "{hours}");
        }
        assert_eq!(time_price_cents(10.0, -5), None);
        assert_eq!(time_price_cents(100_000.0, MAX_HOURLY_RATE_CENTS), None, "absurd totals are refused");
    }

    #[test]
    fn a_price_set_by_hand_tells_what_each_hour_is_worth() {
        assert_eq!(value_per_hour_cents(90_000, 12.0), Some(7_500));
        assert_eq!(value_per_hour_cents(10_000, 3.0), Some(3_333));
        assert_eq!(value_per_hour_cents(0, 3.0), Some(0));
        assert_eq!(value_per_hour_cents(10_000, 0.0), None);
        assert_eq!(value_per_hour_cents(1, 1e-20), None);
        assert_eq!(value_per_hour_cents(1, 1e-16), None);
        assert_eq!(value_per_hour_cents(100_000_000_001, 1.0), None);
        assert_eq!(value_per_hour_cents(100_000_000_000, 1.0), Some(100_000_000_000));
    }

    #[test]
    fn an_existing_archive_gains_the_columns_without_losing_data() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().into()).unwrap();
        {
            let c = db.conn.lock().unwrap();
            c.execute_batch("INSERT INTO artworks(id,code,title,width_cm,height_cm,fixed_price_cents,created_at,updated_at)
                    VALUES('a','A-1','Mare',30,40,50000,'t','t');
                UPDATE studio_settings SET artist_coefficient=2.5,artist_name='Maria Rossi';").unwrap();
            // The archive as written by a build without this feature.
            for (table, column, _) in COLUMNS {
                c.execute_batch(&format!("ALTER TABLE {table} DROP COLUMN {column};")).unwrap();
            }
            assert!(!has_columns(&c).unwrap());
        }
        drop(db);
        for _ in 0..2 {
            let db = crate::db::open(dir.path().into()).unwrap();
            let c = db.conn.lock().unwrap();
            assert!(has_columns(&c).unwrap());
            let version: i64 = c.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
            assert_eq!(version, crate::db::SCHEMA_VERSION);
            let art: (String, i64, Option<f64>, Option<i64>, Option<String>) = c.query_row(
                "SELECT title,fixed_price_cents,work_hours,hourly_rate_override_cents,price_method FROM artworks WHERE id='a'",
                [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
            assert_eq!(art, ("Mare".into(), 50_000, None, None, None));
            let settings: (f64, String, i64, String, bool) = c.query_row(
                "SELECT artist_coefficient,artist_name,hourly_rate_cents,price_method,labor_time_enabled FROM studio_settings",
                [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
            assert_eq!(settings, (2.5, "Maria Rossi".into(), 0, "coefficient".into(), true));
        }
    }

    #[test]
    fn working_time_survives_verified_backup_restore_and_reopen() {
        use std::{fs, path::Path};
        let tmp = tempfile::tempdir().unwrap();
        let active = tmp.path().join("active");
        let db = crate::db::open(active.clone()).unwrap();
        {
            let c = db.conn.lock().unwrap();
            c.execute_batch("INSERT INTO artworks(id,code,title,work_hours,hourly_rate_override_cents,price_method,created_at,updated_at)
                    VALUES('a','A-1','Synthetic',12.5,3000,'time','t','t');
                UPDATE studio_settings SET hourly_rate_cents=2500,price_method='time',labor_time_enabled=0;").unwrap();
        }
        let destination = tmp.path().join("external");
        fs::create_dir(&destination).unwrap();
        let backup = crate::backup::create_backup_core(&db, &destination).unwrap();
        let folder = Path::new(&backup.directory);
        crate::backup::inspect_backup_core(folder).unwrap();
        {
            let c = db.conn.lock().unwrap();
            c.execute_batch("UPDATE artworks SET work_hours=1,hourly_rate_override_cents=NULL,price_method=NULL;
                UPDATE studio_settings SET hourly_rate_cents=0,price_method='coefficient',labor_time_enabled=1;").unwrap();
        }
        let restored = crate::backup::restore_backup_core(&db, folder).unwrap();
        assert!(Path::new(&restored.previous_archive).is_dir());
        drop(db);
        let reopened = crate::db::open(active).unwrap();
        let c = reopened.conn.lock().unwrap();
        let art: (f64, i64, String) = c.query_row("SELECT work_hours,hourly_rate_override_cents,price_method FROM artworks WHERE id='a'",
            [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(art, (12.5, 3000, "time".into()));
        let settings: (i64, String, bool) = c.query_row("SELECT hourly_rate_cents,price_method,labor_time_enabled FROM studio_settings WHERE singleton=1",
            [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(settings, (2500, "time".into(), false));
        let previous = Connection::open_with_flags(Path::new(&restored.previous_archive).join("repertica.sqlite"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let old_hours: f64 = previous.query_row("SELECT work_hours FROM artworks WHERE id='a'", [], |r| r.get(0)).unwrap();
        assert_eq!(old_hours, 1.0, "the previous archive must remain recoverable");
    }

    #[test]
    fn the_database_refuses_impossible_values() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::open(dir.path().into()).unwrap();
        let c = db.conn.lock().unwrap();
        c.execute("INSERT INTO artworks(id,code,title,created_at,updated_at) VALUES('a','A-1','Opera','t','t')", []).unwrap();
        for bad in ["work_hours=0", "work_hours=-2", "hourly_rate_override_cents=0", "price_method='x'"] {
            assert!(c.execute(&format!("UPDATE artworks SET {bad}"), []).is_err(), "{bad}");
        }
        for bad in ["hourly_rate_cents=-1", "price_method='x'", "labor_time_enabled=2"] {
            assert!(c.execute(&format!("UPDATE studio_settings SET {bad}"), []).is_err(), "{bad}");
        }
    }
}
