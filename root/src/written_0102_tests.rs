//! R0102-22: a message the app held back while a run was live was stored with the time it was let go. It says now when it
//! was written (`info.time.written`), to the chat and to the model; the order is that of storing, whatever a clock says.

use serde_json::{Value, json};

use super::*;

#[tokio::test]
async fn a_held_message_has_the_time_it_was_written_and_keeps_its_place() {
    let (url, mock) = crate::switch::tests::mock_upstream("ok").await;
    let st = crate::switch::tests::brain("r0102-written", "omarchy", &url);
    let main = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    // as the app's door posts it: 3 h held (no such wait is real; the hour shows in the header), then one sent at once
    for (text, held) in [("first", None), ("held back", Some(3 * 3_600_000u64)), ("last", None)] {
        let mut meta = json!({ "key": format!("key-{}", text.replace(' ', "-")) });
        if let Some(ms) = held {
            meta["held_ms"] = json!(ms);
        }
        let body = serde_json::from_value(json!({ "parts": [{ "type": "text", "text": text }], "meta": meta })).unwrap();
        let mut h = HeaderMap::new();
        h.insert(door::HEADER, door::TEST_TOKEN.parse().unwrap());
        let r = post_message(State(st.clone()), Path(main.clone()), Query(HashMap::new()), h, Json(body)).await;
        assert_eq!(r.status(), StatusCode::OK);
        let _ = axum::body::to_bytes(r.into_body(), 1 << 20).await;
    }
    let ms = st.sessions.lock().unwrap()[&main].messages.clone();
    let users: Vec<&Value> = ms.iter().filter(|m| m["info"]["role"] == "user").collect();
    assert_eq!(users.iter().map(|m| message_text(m)).collect::<Vec<_>>(), ["first", "held back", "last"]);
    let at = |m: &Value, k: &str| m["info"]["time"][k].as_u64();
    assert_eq!(at(users[1], "written"), at(users[1], "created").map(|t| t - 3 * 3_600_000));
    assert!(at(users[0], "written").is_none() && at(users[2], "written").is_none(), "sent at once: nothing to say");
    let created: Vec<u64> = ms.iter().filter_map(|m| at(m, "created")).collect();
    assert!(created.windows(2).all(|w| w[0] <= w[1]), "the order of storing: {created:?}");
    // the model reads the time he wrote it
    let stamp = clock_stamp((at(users[1], "written").unwrap() / 1000) as i64);
    let sent = mock.seen.lock().unwrap().last().unwrap()["messages"].to_string();
    assert!(sent.contains(&format!("[clock {stamp}]")), "{stamp}: {sent}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
