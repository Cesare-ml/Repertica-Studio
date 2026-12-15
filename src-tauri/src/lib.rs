mod accounts;
mod ai_studio;
mod allocations;
mod archive_code;
mod auto_backup;
pub mod backup;
mod brochures;
mod business_mail;
mod cascade;
mod collectors;
mod commands;
pub mod db;
mod export;
mod finance;
mod gallery;
mod imaging;
mod photo_presets;
mod imported_details;
mod imported_auctions;
mod imported_business;
mod certificate_import;
mod sales_import;
mod movements;
mod auction_import;
mod installments;
mod labor_time;
mod media;
mod media_audit;
mod models;
mod raw_files;
mod receipts;
mod util;
pub mod mcp;
mod mcp_bridge;
mod mcp_audit;
mod mcp_mail;
mod mcp_analysis;
mod mcp_client;
mod receipt_attachments;
mod updater;
mod restore_swap;
mod reveal;
mod mail_watch;
mod auction_online;
mod studio_download;
mod auction_bid_cache;
mod auction_device_session;
mod site_certificates;
mod site_catalog;
mod site_collections;
mod site_queue;
mod site_pilot;
mod shop_inbox;
mod studio_shop;
mod lab_samples;

#[tauri::command]
fn site_pilot_available() -> bool {
    studio_shop::runtime::installed().is_some()
}

/// Background work that reads or changes the archive on its own starts only once the account is open.
pub(crate) fn start_services(app: &tauri::AppHandle) {
    use tauri::Manager;
    app.state::<accounts::Accounts>().services.call_once(|| {
        mail_watch::start(app.clone());
        mcp_bridge::start(app.clone());
        ai_studio::start_automatic_analysis(app.clone());
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let commands: Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
            accounts::account_overview,
            accounts::account_unlock,
            accounts::account_recover,
            accounts::account_switch,
            accounts::account_lock,
            accounts::account_add,
            accounts::account_rename,
            accounts::account_set_pin,
            accounts::account_remove_pin,
            accounts::account_remove,
            studio_download::automatic::archive_receive_preference,
            studio_download::automatic::archive_set_receive,
            studio_download::automatic::archive_receive_online,
            studio_download::automatic::archive_review_details,
            studio_download::automatic::archive_resolve_review,
            studio_download::auction_artwork_identity,
            site_catalog::site_catalog_snapshot,
            site_collections::site_collections_available,
            site_collections::site_collections,
            site_pilot_available,
            site_pilot::site_pilot,
            site_pilot::private_shop_available,
            site_pilot::private_shop_pilot,
            site_pilot::private_shop_close,
            studio_shop::shop_window,
            studio_shop::artworks::shop_artworks,
            business_mail::mail_list_accounts,
            business_mail::mail_save_account,
            business_mail::mail_remove_account,
            business_mail::mail_test_account,
            business_mail::mail_list_folders,
            business_mail::mail_list_messages,
            business_mail::mail_search_messages,
            business_mail::mail_overview,
            business_mail::mail_read_message,
            business_mail::mail_save_attachment,
            business_mail::mail_open_link,
            business_mail::mail_set_seen,
            mail_watch::mail_sync_state,
            mail_watch::mail_sync_now,
            business_mail::mail_list_drafts,
            business_mail::mail_save_draft,
            business_mail::mail_remove_draft,
            business_mail::mail_send,
            brochures::list_brochures,
            brochures::save_brochure,
            brochures::delete_brochure,
            brochures::export_brochure_pdf,
            commands::list_artworks,
            commands::get_artwork_texts,
            imported_details::imported_artwork_details,
            imported_auctions::imported_auction_history,
            imported_business::imported_business_history,
            movements::list_artwork_transfers,
            movements::save_imported_movement,
            auction_import::list_studio_auctions,
            auction_import::studio_auction_evidence,
            auction_import::update_studio_auction,
            auction_import::update_studio_auction_entry,
            certificate_import::update_imported_certificate,
            imported_business::open_imported_certificate,
            auction_bid_cache::auction_bid_snapshot_get,
            auction_bid_cache::auction_bid_snapshot_save,
            site_certificates::site_certificate_list,
            site_certificates::site_certificate_prepare,
            site_certificates::site_certificate_publish,
            site_certificates::site_certificate_open,
            imported_details::save_imported_artwork_details,
            imported_details::imported_artwork_history,
            imported_details::restore_imported_artwork_revision,
            commands::save_artwork,
            commands::create_artwork_full,
            commands::delete_artwork,
            cascade::artwork_deletion_impact,
            cascade::collector_deletion_impact,
            cascade::delete_certificate,
            collectors::list_collectors,
            collectors::save_collector,
            collectors::create_collector_full,
            collectors::delete_collector,
            collectors::list_collector_images,
            collectors::add_collector_image_from_path,
            collectors::collector_image_data,
            collectors::collector_image_thumbnail,
            collectors::delete_collector_image,
            commands::list_sales,
            commands::record_sale,
            commands::delete_sale,
            commands::list_certificates,
            commands::issue_certificate,
            commands::overview,
            commands::data_directory,
            commands::save_artwork_image,
            commands::artwork_image_data,
            commands::save_artwork_image_from_path,
            gallery::list_artwork_gallery,
            gallery::add_artwork_gallery_image,
            gallery::add_artwork_gallery_image_from_path,
            gallery::update_artwork_gallery_caption,
            gallery::update_artwork_gallery_kind,
            reveal::reveal_in_folder,
            updater::check_for_update,
            updater::install_update,
            gallery::promote_artwork_gallery_image,
            gallery::move_artwork_gallery_image,
            gallery::artwork_gallery_image_data,
            gallery::artwork_gallery_thumbnail,
            gallery::delete_artwork_gallery_image,
            media_audit::audit_artwork_media,
            backup::create_backup,
            backup::inspect_backup,
            backup::restore_backup,
            finance::get_studio_settings,
            finance::save_studio_settings,
            finance::save_ui_language,
            finance::list_expenses,
            finance::save_expense,
            finance::delete_expense,
            finance::finance_overview,
            receipts::list_sale_receipts,
            receipts::record_sale_receipt,
            receipts::delete_sale_receipt,
            receipts::list_sale_balances,
            receipts::receipt_year_overview,
            receipt_attachments::get_sale_receipt_attachment,
            receipt_attachments::attach_sale_receipt_file,
            receipt_attachments::sale_receipt_attachment_data,
            receipt_attachments::remove_sale_receipt_attachment,
            receipt_attachments::export_sale_receipt_attachment,
            export::export_ledger_csv,
            mcp::mcp_setup_info,
            mcp_bridge::mcp_permissions,
            mcp_bridge::mcp_save_permissions,
            mcp_bridge::mcp_list_requests,
            mcp_bridge::mcp_history,
            mcp_bridge::mcp_decide_request,
            mcp_client::mcp_clients_status,
            mcp_client::mcp_client_configure,
            mcp_client::mcp_client_remove,
            media::media_list,
            media::media_detail,
            media::media_update,
            media::media_thumbnail,
            media::media_preview,
            media::media_camera_metadata,
            imaging::lens_profile_catalogue,
            photo_presets::photo_preset_list,
            photo_presets::photo_preset_save,
            photo_presets::photo_preset_delete,
            media::media_file_preview,
            media::media_apply_edit,
            media::media_restore_revision,
            media::media_import,
            media::media_tags,
            media::media_create_tag,
            media::media_set_tags,
            media::media_collections,
            media::media_create_collection,
            media::media_delete_collection,
            media::media_collection_add,
            media::media_collection_remove,
            media::media_trash,
            media::media_untrash,
            media::media_purge,
            media::media_export,
            media::media_id_for_path,
            media::media_exact_duplicates,
            media::media_similar,
            media::artwork_set_cover_from_media,
            media::artwork_add_gallery_from_media,
            raw_files::list_artwork_raw_files,
            raw_files::attach_artwork_raw,
            raw_files::remove_artwork_raw,
            raw_files::export_artwork_raw,
            installments::list_sale_installments,
            installments::save_sale_installments,
            installments::generate_installment_plan,
            auto_backup::get_backup_schedule,
            auto_backup::save_backup_schedule,
            auto_backup::run_backup_now,
            allocations::get_allocation_plan,
            allocations::save_allocation_plan,
            archive_code::get_archive_code_policy,
            archive_code::save_archive_code_policy,
            archive_code::next_archive_code,
            auction_online::auction_connection_status,
            auction_online::auction_sign_in,
            auction_online::auction_sign_out,
            auction_online::auction_open_management,
            auction_online::auction_open_sharing,
            auction_online::auction_open_telegram,
            auction_online::auction_api_request,
            auction_online::auction_gallery_session,
            auction_online::auction_published_image,
            auction_online::auction_upload_artwork_image,
            auction_online::auction_upload_gallery_image,
            ai_studio::ai_status,
            ai_studio::ai_usage,
            ai_studio::ai_artwork,
            ai_studio::ai_start,
            ai_studio::ai_refresh,
            ai_studio::ai_apply,
            ai_studio::ai_discard,
            ai_studio::ai_save_text,
            ai_studio::ai_export_analysis
    ]);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().pubkey(updater::PUBLIC_KEY).build())
        .manage(updater::UpdateState::default())
        .manage(mail_watch::MailWatch::default())
        .manage(auction_online::AuctionSession::default())
        .manage(studio_download::automatic::ArchiveSync::default())
        .setup(|app| {
            use tauri::Manager;
            // The archive of the first account is the data folder itself; others are chosen by `accounts`.
            let (accounts, database) = accounts::boot(app.path().app_local_data_dir()?)?;
            if !accounts.is_primary() {
                auction_device_session::bind_account(accounts.current());
            }
            if let (Some(name), Some(window)) = (accounts.title_name(), app.get_webview_window("main")) {
                window.set_title(&format!("Repertica Studio — {name}"))?;
            }
            studio_shop::runtime::discover(app.handle());
            let locked = accounts.is_locked();
            app.manage(database);
            app.manage(accounts);
            // Scheduled backups run even while the account is locked: they show nothing.
            auto_backup::start(app.handle().clone());
            if !locked {
                start_services(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::Manager;
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                studio_shop::revoke(window.app_handle());
            }
        })
        .invoke_handler(move |invoke| {
            use tauri::Manager;
            // While an account is locked the window can only ask to open it or to switch.
            // The local storefront and desk have no native archive privileges.
            let allowed = invoke.message.webview_ref().label() == "main"
                && invoke.message.webview_ref().try_state::<accounts::Accounts>()
                .is_some_and(|accounts| accounts.permits(invoke.message.command()));
            if !allowed {
                invoke.resolver.reject("account_locked");
                return true;
            }
            commands(invoke)
        })
        .run(tauri::generate_context!())
        .expect("unable to start Repertica Studio");
}
