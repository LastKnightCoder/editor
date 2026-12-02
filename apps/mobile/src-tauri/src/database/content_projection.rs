use serde_json::{Number, Value};

fn numbers_equal(left: &Number, right: &Number) -> bool {
    if left == right {
        return true;
    }
    if left.is_f64() && right.is_f64() {
        return left.as_f64() == right.as_f64();
    }
    let (float, integer) = if left.is_f64() {
        (left, right)
    } else if right.is_f64() {
        (right, left)
    } else {
        return false;
    };
    let Some(float) = float.as_f64() else {
        return false;
    };
    let integer = integer
        .as_i64()
        .map(i128::from)
        .or_else(|| integer.as_u64().map(i128::from));
    float.fract() == 0.0 && integer.is_some_and(|integer| float as i128 == integer)
}

fn json_equal(left: &Value, right: &Value) -> bool {
    if left == right {
        return true;
    }
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => numbers_equal(left, right),
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left, right)| json_equal(left, right))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left.iter().all(|(key, value)| {
                    right.get(key).is_some_and(|right| json_equal(value, right))
                })
        }
        _ => false,
    }
}

pub(super) fn equal(previous: &Value, next: &Value) -> bool {
    let (Some(previous), Some(next)) = (previous.as_array(), next.as_array()) else {
        return false;
    };
    previous.len() == next.len()
        && previous.iter().zip(next).all(|(node, candidate)| {
            if node == candidate {
                return true;
            }
            let (Some(node), Some(candidate)) = (node.as_object(), candidate.as_object()) else {
                return false;
            };
            let text = node.get("text").is_some_and(Value::is_string)
                && candidate.get("text").is_some_and(Value::is_string)
                && node.get("children").is_none_or(Value::is_null)
                && candidate.get("children").is_none_or(Value::is_null);
            if text {
                let default = Value::String("formatted".into());
                if !json_equal(
                    node.get("type")
                        .filter(|value| !value.is_null())
                        .unwrap_or(&default),
                    candidate
                        .get("type")
                        .filter(|value| !value.is_null())
                        .unwrap_or(&default),
                ) {
                    return false;
                }
            }
            let previous_keys = node.keys().filter(|key| !text || key.as_str() != "type");
            let next_count = candidate
                .keys()
                .filter(|key| !text || key.as_str() != "type")
                .count();
            previous_keys.clone().count() == next_count
                && previous_keys.into_iter().all(|key| {
                    candidate.get(key).is_some_and(|right| {
                        if key == "children" && node[key].is_array() && right.is_array() {
                            equal(&node[key], right)
                        } else {
                            json_equal(&node[key], right)
                        }
                    })
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_equality_matches_shared_contract_fixtures() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/content-projection-equality-v1.json"
        ))
        .unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let expected = case["equal"].as_bool().unwrap();
            assert_eq!(
                equal(&case["previous"], &case["next"]),
                expected,
                "{}",
                case["name"]
            );
            assert_eq!(
                equal(&case["next"], &case["previous"]),
                expected,
                "{}",
                case["name"]
            );
        }
    }
}
