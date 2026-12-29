#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backlinks;
mod documents;
mod external_links;
mod full_text_search;
mod images;
mod launch;
mod link_health;
mod markdown;
mod missing_notes;
mod note_links;
mod notes;
mod quick_search;
mod recovery;
mod rename_links;
mod spelling;
mod themes;
mod watching;
mod workspace;
mod workspace_scan;

use tauri::{Emitter, Manager};
use tauri_plugin_fs::FsExt;

fn main() {
    // Release Windows GUI binaries have no console by default. Reuse the
    // caller's console for --help/--version/errors without creating a new one.
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::System::Console::AttachConsole(
            windows_sys::Win32::System::Console::ATTACH_PARENT_PROCESS,
        );
    }
    let args: Result<Vec<String>, _> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.into_string())
        .collect();
    let initial = args
        .map_err(|_| "Arguments must be valid Unicode.".to_owned())
        .and_then(|args| {
            let cwd = std::env::current_dir().map_err(|error| error.to_string())?;
            launch::parse(&args, &cwd)
        });
    let initial = match initial {
        Ok(launch::Command::ShowHelp) => {
            print!("{}", launch::HELP);
            return;
        }
        Ok(launch::Command::ShowVersion) => {
            println!("Textgate {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        Ok(command) => command,
        Err(error) => {
            eprintln!("Textgate: {error}\nUse textgate --help for usage.");
            std::process::exit(2);
        }
    };
    #[cfg(target_os = "macos")]
    spelling::enable();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            launch::receive(
                app,
                launch::parse(
                    &args.into_iter().skip(1).collect::<Vec<_>>(),
                    std::path::Path::new(&cwd),
                ),
                true,
            );
        }))
        .manage(launch::OpenRequests::default())
        .manage(documents::Documents::default())
        .manage(recovery::Recovery::default())
        .manage(watching::Watching::default())
        .manage(backlinks::WorkspaceIndex::default())
        .manage(rename_links::Renames::default())
        .manage(images::DroppedImages::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
                && let Some((token, count)) =
                    images::stage_dropped(&window.state::<images::DroppedImages>(), paths.clone())
            {
                let _ = window.emit_to(
                    window.label(),
                    "image-drop",
                    serde_json::json!({
                        "token": token,
                        "count": count,
                        "x": position.x,
                        "y": position.y,
                    }),
                );
            }
        })
        .invoke_handler(tauri::generate_handler![
            themes::theme_state,
            markdown::render_markdown,
            markdown::note_heading_line,
            note_links::resolve_note_link,
            external_links::open_web_link,
            backlinks::workspace_backlinks,
            link_health::workspace_link_health,
            quick_search::search_workspace_notes,
            full_text_search::search_workspace_text,
            rename_links::prepare_note_rename,
            rename_links::preview_note_rename,
            rename_links::begin_note_rename,
            rename_links::step_note_rename,
            rename_links::stop_note_rename,
            rename_links::pending_note_rename,
            rename_links::acknowledge_note_rename,
            rename_links::retry_note_rename,
            notes::create_note,
            missing_notes::prepare_missing_note,
            missing_notes::create_missing_note,
            images::load_note_image,
            images::save_note_image,
            images::import_dropped_images,
            documents::new_document,
            documents::close_document,
            documents::open_document,
            documents::keep_document,
            documents::save_document,
            recovery::restore_session,
            recovery::checkpoint_session,
            watching::poll_disk_changes,
            workspace::open_workspace,
            workspace::workspace,
            workspace::close_workspace,
            workspace::list_folder,
            workspace::create_entry,
            workspace::rename_entry,
            workspace::trash_entry,
            workspace::reveal_entry,
            launch::take_open_requests
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(move |app| {
            // The dialog plugin adds each chosen file to the fs scope.
            let grant = app.state::<documents::Documents>().granter();
            app.fs_scope().listen(move |event| {
                if let tauri::fs::Event::PathAllowed(path) = event {
                    grant(path);
                }
            });
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                spelling::enable(&window)?;
            }
            workspace::restore(app.handle());
            launch::receive(app.handle(), Ok(initial), true);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to run Textgate")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            match _event {
                tauri::RunEvent::Opened { urls } => {
                    let command = launch::from_urls(&urls);
                    launch::receive(_app, command, false);
                }
                tauri::RunEvent::Reopen { .. } => launch::focus(_app),
                _ => {}
            }
        });
}
