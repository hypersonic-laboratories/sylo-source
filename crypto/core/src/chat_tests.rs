//! What the vectors of a chat's objects don't reach (crypto objects spec, rules 377 to 382).

use crate::cbor::{self, Map, Value};
use crate::chat_message::padded;

#[test]
fn a_message_of_any_length_is_padded_with_the_fewest_zero_bytes_that_fit() {
    for len in 1..=1200_usize {
        let message = alloc::vec![7_u8; len];
        let payload = padded(&message).unwrap();
        assert!(payload.len().is_multiple_of(256), "{len}");
        let map = cbor::decode(&payload, payload.len()).unwrap();
        let pad = map.as_map().and_then(|map| map.get("pad")).and_then(Value::as_bytes).map(<[u8]>::len);
        let whole = |pad: usize| {
            let map = Map::new().with("m", Value::bytes(&message)).unwrap().with("pad", Value::Bytes(alloc::vec![0; pad])).unwrap();
            cbor::encode(&Value::Map(map)).unwrap().len()
        };
        let fewest = (0..600_usize).find(|pad| whole(*pad).is_multiple_of(256));
        assert_eq!(pad, fewest, "{len}");
    }
}
