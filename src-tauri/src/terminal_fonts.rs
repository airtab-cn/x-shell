#[cfg(any(target_os = "macos", windows))]
use std::collections::BTreeSet;

#[cfg(not(any(target_os = "macos", windows)))]
pub fn installed() -> Vec<String> {
    Vec::new()
}

#[cfg(target_os = "macos")]
pub fn installed() -> Vec<String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSFont, NSFontManager, NSFontTraitMask};

    let Some(main_thread) = MainThreadMarker::new() else {
        return Vec::new();
    };
    let manager = NSFontManager::sharedFontManager(main_thread);
    let Some(faces) = manager.availableFontNamesWithTraits(NSFontTraitMask::FixedPitchFontMask)
    else {
        return Vec::new();
    };
    faces
        .iter()
        .filter_map(|face| NSFont::fontWithName_size(&face, 12.0)?.familyName())
        .map(|family| family.to_string())
        .filter(|name| !name.starts_with('.'))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(windows)]
pub fn installed() -> Vec<String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW, TEXTMETRICW,
        TMPF_FIXED_PITCH,
    };

    unsafe extern "system" fn collect(
        font: *const LOGFONTW,
        metrics: *const TEXTMETRICW,
        _: u32,
        context: isize,
    ) -> i32 {
        // GDI sets TMPF_FIXED_PITCH for variable-width fonts.
        if (*metrics).tmPitchAndFamily & TMPF_FIXED_PITCH == 0 {
            let name = &(*font).lfFaceName;
            let end = name.iter().position(|c| *c == 0).unwrap_or(name.len());
            let name = String::from_utf16_lossy(&name[..end]);
            if !name.is_empty() && !name.starts_with('@') {
                (*(context as *mut BTreeSet<String>)).insert(name);
            }
        }
        1
    }

    let mut families = BTreeSet::new();
    // The callback is synchronous and the context lives until enumeration ends.
    unsafe {
        let dc = GetDC(null_mut());
        if !dc.is_null() {
            let filter = LOGFONTW {
                lfCharSet: DEFAULT_CHARSET,
                ..Default::default()
            };
            EnumFontFamiliesExW(
                dc,
                &filter,
                Some(collect),
                &mut families as *mut BTreeSet<String> as isize,
                0,
            );
            ReleaseDC(null_mut(), dc);
        }
    }
    families.into_iter().collect()
}
