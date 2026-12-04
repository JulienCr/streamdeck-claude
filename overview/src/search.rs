use crate::model::Session;

/// Lowercases and strips the common Latin accents so "Écran" matches "ecran".
pub fn fold(s: &str) -> String {
    s.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        })
        .collect()
}

/// True when every whitespace-separated term of `query` is a substring of the session's searchable fields.
pub fn matches(s: &Session, query: &str) -> bool {
    let terms: Vec<String> = query.split_whitespace().map(fold).collect();
    if terms.is_empty() {
        return true;
    }
    let slot = s.slot.map(|n| n.to_string());
    let fields = [
        Some(s.title.as_str()),
        s.recap.as_deref(),
        s.branch.as_deref(),
        Some(s.state_label.as_str()),
        s.tool.as_deref(),
        s.model.as_deref(),
        slot.as_deref(),
    ];
    let haystack = fold(&fields.into_iter().flatten().collect::<Vec<_>>().join(" "));
    terms.iter().all(|t| haystack.contains(t.as_str()))
}

/// Moves the selection by `delta` within `order`, clamped at both ends (no wrap).
/// Without a (valid) current id, a positive delta picks the first entry and a negative one the last.
pub fn step(order: &[&str], current: Option<&str>, delta: i32) -> Option<String> {
    if order.is_empty() {
        return None;
    }
    let last = order.len() - 1;
    let idx = match current.and_then(|c| order.iter().position(|id| *id == c)) {
        Some(i) => (i as i64 + delta as i64).clamp(0, last as i64) as usize,
        None if delta > 0 => 0,
        None if delta < 0 => last,
        None => return None,
    };
    Some(order[idx].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::test_session;

    fn session() -> Session {
        let mut s = test_session("a", "idle", Some(3), None);
        s.title = "Refonte de l'écran d'accueil".into();
        s.branch = Some("feat/Login-Çedille".into());
        s.state_label = "Inactive".into();
        s.tool = Some("Bash".into());
        s
    }

    #[test]
    fn folds_accents_and_case() {
        assert_eq!(fold("ÉCRAN Où çà"), "ecran ou ca");
        assert!(matches(&session(), "ECRAN"));
        assert!(matches(&session(), "accüeil"));
    }

    #[test]
    fn all_terms_must_match() {
        assert!(matches(&session(), "ecran accueil"));
        assert!(!matches(&session(), "ecran absent"));
        assert!(matches(&session(), "   "));
    }

    #[test]
    fn other_fields_match() {
        assert!(matches(&session(), "cedille"));
        assert!(matches(&session(), "bash"));
        assert!(matches(&session(), "inactive"));
        assert!(matches(&session(), "3"));
        assert!(!matches(&session(), "9"));
    }

    #[test]
    fn step_without_selection() {
        let order = ["a", "b", "c"];
        assert_eq!(step(&order, None, 1).as_deref(), Some("a"));
        assert_eq!(step(&order, None, -1).as_deref(), Some("c"));
        assert_eq!(step(&[], None, 1), None);
    }

    #[test]
    fn step_clamps_at_ends() {
        let order = ["a", "b", "c"];
        assert_eq!(step(&order, Some("b"), 1).as_deref(), Some("c"));
        assert_eq!(step(&order, Some("c"), 1).as_deref(), Some("c"));
        assert_eq!(step(&order, Some("a"), -1).as_deref(), Some("a"));
    }

    #[test]
    fn step_from_unknown_current_acts_like_none() {
        let order = ["a", "b"];
        assert_eq!(step(&order, Some("gone"), 1).as_deref(), Some("a"));
        assert_eq!(step(&order, Some("gone"), -1).as_deref(), Some("b"));
    }
}
