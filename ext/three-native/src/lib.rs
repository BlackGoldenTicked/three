//! THREE's own Rust: an nshm of the app's own (`nsh.json`
//! `"dependencies"`), what `App.tsx` imports from `three-native`.
//!
//! It reaches two things nsh's TSX API does not expose: the macOS Dock tile
//! (`NSDockTile.contentView`, `NSDockTile.badgeLabel`) and the user's
//! calendars (EventKit). Everything AppKit and EventKit want runs through
//! [`ModuleCx::run_on_main_thread`].

use nsh_core::prelude::*;

/// What the nshm exports to TSX, imported from `three-native`.
#[native_module("three-native")]
fn native(registry: &mut Registry) {
    registry.module::<Dock>();
    registry.module::<Calendar>();
}

/// The app's tile in the Dock: its icon and its badge. Nothing happens off
/// macOS.
#[module]
pub struct Dock;

#[module]
impl Dock {
    /// Makes the PNG `png` the app's icon in the Dock. Resolves once it is
    /// set; a PNG AppKit cannot read leaves the icon it has.
    pub fn set_icon(png: Vec<u8>, cx: &mut ModuleCx) {
        cx.run_on_main_thread(move || dock_icon(&png));
    }

    /// Sets the Dock's badge to `label`; an empty string or `null` clears
    /// it. Resolves once it is set.
    ///
    /// The label is written and reads back, but the Dock of the nsh 0.7.2
    /// host draws no badge (`showsApplicationBadge` stays false however it
    /// is set), so `App.tsx` draws the count into the icon instead.
    pub fn set_badge(label: Option<String>, cx: &mut ModuleCx) {
        cx.run_on_main_thread(move || dock_badge(label.as_deref()));
    }

    /// Puts the app's own icon back to the size every other app's icon has.
    /// The host resets it now and then, so `App.tsx` calls this on a slow
    /// timer as well as whenever it repaints the Dock tile.
    pub fn pin_icon(cx: &mut ModuleCx) {
        cx.run_on_main_thread(|| pin_app_icon());
    }

    /// Whether the Dock's icon and badge can be set here (macOS).
    pub fn available() -> bool {
        cfg!(target_os = "macos")
    }
}

/// The user's calendars (EventKit): what is coming up, and writing a task
/// into them. Off macOS every function answers as if there were no access.
#[module]
pub struct Calendar;

#[module]
impl Calendar {
    /// Whether calendars can be reached here (macOS).
    pub fn available() -> bool {
        cfg!(target_os = "macos")
    }

    /// What the system lets this app do with events: `"full"`,
    /// `"writeOnly"`, `"denied"`, `"restricted"`, `"notDetermined"` or
    /// `"unsupported"`.
    pub fn access() -> String {
        calendar_access()
    }

    /// Asks for full access to events; the system asks the user the first
    /// time. It answers at once: poll [`Calendar::access`] to see what the
    /// user chose.
    pub fn request(cx: &mut ModuleCx) {
        cx.run_on_main_thread(request_calendar_access);
    }

    /// The events between two instants (milliseconds since the epoch), as a
    /// JSON array of `{ id, title, start, end, allDay, calendar, location }`
    /// with `start` and `end` in milliseconds. An empty array when there is
    /// no access.
    pub async fn events(from_ms: f64, to_ms: f64) -> String {
        match run_on_main_thread(move || calendar_events(from_ms, to_ms)).await {
            Ok(events) => events,
            Err(_) => "[]".into(),
        }
    }

    /// Writes an event into the default calendar and answers its identifier;
    /// an empty string when it could not be saved.
    pub async fn add(title: String, start_ms: f64, end_ms: f64, notes: Option<String>) -> String {
        match run_on_main_thread(move || {
            calendar_add(&title, start_ms, end_ms, notes.as_deref())
        })
        .await
        {
            Ok(id) => id,
            Err(_) => String::new(),
        }
    }

    /// Removes the event `id`; answers whether it is gone.
    pub async fn remove(id: String) -> bool {
        run_on_main_thread(move || calendar_remove(&id))
            .await
            .unwrap_or(false)
    }
}

/* ---- Dock ---- */

#[cfg(target_os = "macos")]
fn dock_icon(png: &[u8]) {
    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2::{AnyThread as _, MainThreadMarker, MainThreadOnly as _};
    use objc2_app_kit::{NSApplication, NSImage, NSImageScaling, NSImageView};
    use objc2_foundation::{NSData, NSPoint, NSRect, NSSize};

    thread_local! {
        /// The one view the Dock tile holds, made once and kept: the tile
        /// keeps it alive, and an animated icon swaps its image many times a
        /// second.
        static ICON_VIEW: RefCell<Option<Retained<NSImageView>>> = const { RefCell::new(None) };
    }

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let data = NSData::with_bytes(png);
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        // A PNG AppKit cannot read: the icon keeps what it has.
        return;
    };
    let tile = NSApplication::sharedApplication(mtm).dockTile();
    let size = tile.size();
    pin_app_icon();
    // A size in points keeps a 2x PNG from being laid out twice as large as
    // it should be inside the tile.
    image.setSize(NSSize::new(size.width, size.height));

    let view = ICON_VIEW.with(|slot| {
        let mut slot = slot.borrow_mut();
        if let Some(view) = slot.as_ref() {
            return view.clone();
        }
        let view = NSImageView::initWithFrame(
            NSImageView::alloc(mtm),
            NSRect::new(NSPoint::new(0.0, 0.0), size),
        );
        view.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
        // The view sits in no window, the Dock tile hosts it; a layer of its
        // own is what makes it draw there.
        view.setWantsLayer(true);
        *slot = Some(view.clone());
        view
    });
    view.setFrameSize(size);
    view.setImage(Some(&image));
    // The tile draws this view instead of the app's icon. The app's own icon
    // (`applicationIconImage`) is left alone: setting it to a 512 pt image
    // made the icon enormous in the Command-Tab switcher, which draws it at
    // its own size in points.
    tile.setContentView(Some(&view));
    tile.display();
}

/// Pins the app's own icon (`applicationIconImage`) to the size in points every
/// other app's icon has.
///
/// The Command-Tab switcher, Spotlight and Finder draw that image at its own
/// size in points. The host builds it from the 1024 px `icon.png` and never
/// sets one, so AppKit takes it for 1024 pt — twice the 512 pt a normal app
/// icon measures, and several times what the switcher lays out. The Dock is
/// unaffected: its tile draws our content view instead.
///
/// The host may put its own image back later, so this is cheap enough to call
/// again and again: it reads one property and returns unless the size is off.
#[cfg(target_os = "macos")]
fn pin_app_icon() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSSize;

    /// What an icon out of a normal `.icns` measures to AppKit.
    const STANDARD: NSSize = NSSize {
        width: 512.0,
        height: 512.0,
    };

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    let Some(icon) = app.applicationIconImage() else {
        return;
    };
    let current = icon.size();
    if (current.width - STANDARD.width).abs() < 1.0 && (current.height - STANDARD.height).abs() < 1.0
    {
        return;
    }
    icon.setSize(STANDARD);
    // SAFETY: the setter is unsafe only because it might not take `None`;
    // this passes the image it just handed back.
    unsafe { app.setApplicationIconImage(Some(&icon)) };
}

#[cfg(target_os = "macos")]
fn dock_badge(label: Option<&str>) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSString;

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let label = label
        .filter(|text| !text.is_empty())
        .map(NSString::from_str);
    let tile = NSApplication::sharedApplication(mtm).dockTile();
    // `NSDockTile`'s documented property; nil clears the badge. `display()`
    // is what makes the Dock redraw: setting the label alone does not.
    tile.setBadgeLabel(label.as_deref());
    tile.display();
}

#[cfg(not(target_os = "macos"))]
fn dock_icon(_png: &[u8]) {}

#[cfg(not(target_os = "macos"))]
fn pin_app_icon() {}

#[cfg(not(target_os = "macos"))]
fn dock_badge(_label: Option<&str>) {}

/* ---- Calendars ---- */

#[cfg(target_os = "macos")]
fn calendar_access() -> String {
    use objc2_event_kit::{EKAuthorizationStatus, EKEntityType, EKEventStore};

    // SAFETY: a class method that only reads the app's own authorization.
    let status = unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) };
    if status == EKAuthorizationStatus::FullAccess {
        "full".into()
    } else if status == EKAuthorizationStatus::WriteOnly {
        "writeOnly".into()
    } else if status == EKAuthorizationStatus::Denied {
        "denied".into()
    } else if status == EKAuthorizationStatus::Restricted {
        "restricted".into()
    } else if status == EKAuthorizationStatus::NotDetermined {
        "notDetermined".into()
    } else {
        "unsupported".into()
    }
}

#[cfg(target_os = "macos")]
fn request_calendar_access() {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_event_kit::EKEventStore;
    use objc2_foundation::NSError;

    // SAFETY: a fresh store, used on this thread only.
    let store = unsafe { EKEventStore::new() };
    // The handler only has to exist: `App.tsx` polls `Calendar.access()` for
    // the answer. It is leaked on purpose, as EventKit keeps it until it
    // calls it.
    let handler: RcBlock<dyn Fn(Bool, *mut NSError)> =
        RcBlock::new(|_granted: Bool, _error: *mut NSError| {});
    let handler = RcBlock::into_raw(handler);
    // SAFETY: `handler` is a live block of the type the method takes.
    unsafe { store.requestFullAccessToEventsWithCompletion(handler) };
}

#[cfg(target_os = "macos")]
fn calendar_events(from_ms: f64, to_ms: f64) -> String {
    use objc2_event_kit::EKEventStore;
    use objc2_foundation::NSDate;

    if calendar_access() != "full" {
        return "[]".into();
    }
    // SAFETY: a fresh store, used on this thread only.
    let store = unsafe { EKEventStore::new() };
    let from = NSDate::dateWithTimeIntervalSince1970(from_ms / 1000.0);
    let to = NSDate::dateWithTimeIntervalSince1970(to_ms / 1000.0);
    // SAFETY: the predicate comes from the store that runs the query, which
    // is what `eventsMatchingPredicate:` requires.
    let events = unsafe {
        let predicate = store.predicateForEventsWithStartDate_endDate_calendars(&from, &to, None);
        store.eventsMatchingPredicate(&predicate)
    };

    let mut out = Vec::new();
    for event in events.iter() {
        // SAFETY: reading an event this store returned; nothing is mutated.
        let (id, calendar, location, title, start, end, all_day) = unsafe {
            (
                event
                    .eventIdentifier()
                    .map(|value| value.to_string())
                    .unwrap_or_default(),
                event
                    .calendar()
                    .map(|value| value.title().to_string())
                    .unwrap_or_default(),
                event
                    .location()
                    .map(|value| value.to_string())
                    .unwrap_or_default(),
                event.title().to_string(),
                event.startDate().timeIntervalSince1970() * 1000.0,
                event.endDate().timeIntervalSince1970() * 1000.0,
                event.isAllDay(),
            )
        };
        out.push(serde_json::json!({
            "id": id,
            "title": title,
            "start": start,
            "end": end,
            "allDay": all_day,
            "calendar": calendar,
            "location": location,
        }));
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
}

#[cfg(target_os = "macos")]
fn calendar_add(title: &str, start_ms: f64, end_ms: f64, notes: Option<&str>) -> String {
    use objc2_event_kit::{EKEvent, EKEventStore, EKSpan};
    use objc2_foundation::{NSDate, NSString};

    if calendar_access() != "full" {
        return String::new();
    }
    // SAFETY: a fresh store, used on this thread only.
    let store = unsafe { EKEventStore::new() };
    // SAFETY: the event belongs to the store that saves it, which is what
    // `saveEvent:span:commit:error:` requires.
    let event = unsafe { EKEvent::eventWithEventStore(&store) };
    // SAFETY: setting fields of this thread's own event.
    unsafe {
        event.setTitle(Some(&NSString::from_str(title)));
        event.setStartDate(Some(&NSDate::dateWithTimeIntervalSince1970(start_ms / 1000.0)));
        event.setEndDate(Some(&NSDate::dateWithTimeIntervalSince1970(end_ms / 1000.0)));
        if let Some(notes) = notes.filter(|text| !text.is_empty()) {
            event.setNotes(Some(&NSString::from_str(notes)));
        }
        // Reading the store's own default calendar.
        if let Some(calendar) = store.defaultCalendarForNewEvents() {
            event.setCalendar(Some(&calendar));
        }
    }
    // SAFETY: the event is this store's, and the span is one of its own.
    let saved = unsafe { store.saveEvent_span_commit_error(&event, EKSpan::ThisEvent, true) };
    match saved {
        // SAFETY: reading the identifier of the event just saved.
        Ok(()) => unsafe {
            event
                .eventIdentifier()
                .map(|value| value.to_string())
                .unwrap_or_default()
        },
        Err(_) => String::new(),
    }
}

#[cfg(target_os = "macos")]
fn calendar_remove(id: &str) -> bool {
    use objc2_event_kit::{EKEventStore, EKSpan};
    use objc2_foundation::NSString;

    if calendar_access() != "full" {
        return false;
    }
    // SAFETY: a fresh store, used on this thread only.
    let store = unsafe { EKEventStore::new() };
    // SAFETY: the identifier is looked up in this store, and the event that
    // comes back is this store's.
    unsafe {
        let Some(event) = store.eventWithIdentifier(&NSString::from_str(id)) else {
            return false;
        };
        store
            .removeEvent_span_commit_error(&event, EKSpan::ThisEvent, true)
            .is_ok()
    }
}

#[cfg(not(target_os = "macos"))]
fn calendar_access() -> String {
    "unsupported".into()
}

#[cfg(not(target_os = "macos"))]
fn request_calendar_access() {}

#[cfg(not(target_os = "macos"))]
fn calendar_events(_from_ms: f64, _to_ms: f64) -> String {
    "[]".into()
}

#[cfg(not(target_os = "macos"))]
fn calendar_add(_title: &str, _start_ms: f64, _end_ms: f64, _notes: Option<&str>) -> String {
    String::new()
}

#[cfg(not(target_os = "macos"))]
fn calendar_remove(_id: &str) -> bool {
    false
}
