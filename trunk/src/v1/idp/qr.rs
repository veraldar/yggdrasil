//! QR codes as inline SVG (no data: URI, no inline style — the shell CSP allows neither).

pub fn svg(data: &str) -> String {
    use qrcode::render::svg;
    match qrcode::QrCode::with_error_correction_level(data.as_bytes(), qrcode::EcLevel::M) {
        Ok(code) => code
            .render::<svg::Color>()
            .min_dimensions(200, 200)
            .quiet_zone(true)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
        Err(_) => String::new(),
    }
}

/// A QR for a terminal (v1.1 M6): the `qrcode` crate's unicode renderer, two modules per character
/// (U+2580 ▀, U+2584 ▄, U+2588 █, space), with the quiet zone. Drawn for a dark terminal: a light
/// module is a lit block, a dark module is the background — so a phone camera sees dark on light.
pub fn text(data: &str) -> String {
    use qrcode::render::unicode::Dense1x2;
    match qrcode::QrCode::with_error_correction_level(data.as_bytes(), qrcode::EcLevel::M) {
        Ok(code) => code.render::<Dense1x2>().dark_color(Dense1x2::Light).light_color(Dense1x2::Dark).quiet_zone(true).build(),
        Err(_) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    /// Read `text()` back into modules (true = dark): what a camera sees on a dark terminal.
    pub fn decode_text(t: &str) -> Vec<Vec<bool>> {
        let mut rows = vec![];
        for line in t.lines() {
            let (mut top, mut bot) = (vec![], vec![]);
            for ch in line.chars() {
                // lit = light module; ' ' = both dark, '█' = both light, '▀' top light, '▄' bottom light
                let (t_lit, b_lit) = match ch {
                    ' ' => (false, false),
                    '\u{2588}' => (true, true),
                    '\u{2580}' => (true, false),
                    '\u{2584}' => (false, true),
                    other => panic!("unexpected {other:?}"),
                };
                top.push(!t_lit);
                bot.push(!b_lit);
            }
            rows.push(top);
            rows.push(bot);
        }
        rows
    }

    #[test]
    fn text_is_the_same_code_as_the_link() {
        let link = "https://ljoolq.veraldar.org/claim#t=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
        let t = super::text(link);
        let rows = decode_text(&t);
        let code = qrcode::QrCode::with_error_correction_level(link.as_bytes(), qrcode::EcLevel::M).unwrap();
        let w = code.width();
        let q = 4; // the quiet zone
        assert!(rows.len() >= w + 2 * q && rows[0].len() == w + 2 * q, "{}x{} for {w}", rows.len(), rows[0].len());
        for y in 0..rows.len().min(w + 2 * q) {
            for x in 0..w + 2 * q {
                let want = y >= q && x >= q && y < w + q && x < w + q && code[(x - q, y - q)] == qrcode::Color::Dark;
                assert_eq!(rows[y][x], want, "module {x},{y}");
            }
        }
        assert!(super::text("").len() > 0);
    }

    #[test]
    fn svg_has_no_inline_style() {
        let s = super::svg("otpauth://totp/x:y?secret=ABC");
        assert!(s.starts_with("<?xml") || s.starts_with("<svg"), "{}", &s[..40]);
        assert!(!s.contains("style="), "CSP blocks inline style attributes");
        assert!(s.contains("<path") || s.contains("<rect"));
    }
}
