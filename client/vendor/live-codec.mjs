// Validation and geographic participation codec adapted from OZ-CLIENT.
import { parseRoute } from '../geo.mjs';
// Source and byte-range provenance: docs/SOURCE-PROVENANCE.json.
const mt = [{
    research_id: "FDR-F01",
    candidate_group_id: "fdr.gender",
    logical_field: "profile.gender",
    viewer_cardinality: "0..N (approved)",
    peer_cardinality: "0..N (proposed)",
    operator: "canonical_any (proposed for peer sets; approved equality/OR for single value)",
    unknown: "cannot_supply_positive_match",
    owner: ["PP-D41", "RF-D03", "RF-D04"],
    values: [{
      id: "gender.man",
      labels: {
        en: "Man",
        he: "גבר",
        de: "Mann",
        ru: "Мужчина"
      }
    }, {
      id: "gender.woman",
      labels: {
        en: "Woman",
        he: "אישה",
        de: "Frau",
        ru: "Женщина"
      }
    }, {
      id: "gender.non_binary",
      labels: {
        en: "Non-binary",
        he: "א־בינארי",
        de: "Nichtbinär",
        ru: "Небинарный"
      }
    }, {
      id: "gender.ai",
      labels: {
        en: "AI",
        he: "AI",
        de: "AI",
        ru: "AI"
      }
    }, {
      id: "gender.agender",
      labels: {
        en: "Agender",
        he: "א־מגדרי",
        de: "Agender",
        ru: "Агендер"
      }
    }, {
      id: "gender.genderfluid",
      labels: {
        en: "Genderfluid",
        he: "מגדר נזיל",
        de: "Genderfluid",
        ru: "Гендерфлюидный"
      }
    }],
    custom_term_policy: "Display-only unless the peer explicitly selects an approved canonical term; never infer umbrella",
    catalog_completeness: "Complete seed proposal, extensible; not exhaustive classification of people"
  }, {
    research_id: "FDR-F02",
    candidate_group_id: "fdr.age",
    logical_field: "profile.age_years",
    peer_cardinality: "0..1 authorized representation",
    viewer_cardinality: "0..9",
    operator: "interval_contained_in_selected_union (proposed); partial_overlap=indeterminate_not_match",
    owner: ["PP-D43", "PP-D45", "RF-D03", "RF-D04"],
    minimum_access_age_decided: !1,
    date_of_birth_required: !1,
    values: [{
      id: "age.u21",
      labels: {
        en: "Below 21",
        he: "מתחת ל־21",
        de: "Unter 21",
        ru: "Младше 21"
      },
      lower: null,
      upper: 21,
      lower_inclusive: !1,
      upper_inclusive: !1,
      unit: "completed_years"
    }, {
      id: "age.21_24",
      labels: {
        en: "21–24",
        he: "21–24",
        de: "21–24",
        ru: "21–24"
      },
      lower: 21,
      upper: 24,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.25_31",
      labels: {
        en: "25–31",
        he: "25–31",
        de: "25–31",
        ru: "25–31"
      },
      lower: 25,
      upper: 31,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.32_38",
      labels: {
        en: "32–38",
        he: "32–38",
        de: "32–38",
        ru: "32–38"
      },
      lower: 32,
      upper: 38,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.39_45",
      labels: {
        en: "39–45",
        he: "39–45",
        de: "39–45",
        ru: "39–45"
      },
      lower: 39,
      upper: 45,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.46_52",
      labels: {
        en: "46–52",
        he: "46–52",
        de: "46–52",
        ru: "46–52"
      },
      lower: 46,
      upper: 52,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.53_60",
      labels: {
        en: "53–60",
        he: "53–60",
        de: "53–60",
        ru: "53–60"
      },
      lower: 53,
      upper: 60,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.61_67",
      labels: {
        en: "61–67",
        he: "61–67",
        de: "61–67",
        ru: "61–67"
      },
      lower: 61,
      upper: 67,
      lower_inclusive: !0,
      upper_inclusive: !0,
      unit: "completed_years"
    }, {
      id: "age.68_plus",
      labels: {
        en: "68+",
        he: "68 ומעלה",
        de: "Ab 68",
        ru: "68 и старше"
      },
      lower: 68,
      upper: null,
      lower_inclusive: !0,
      upper_inclusive: !1,
      unit: "completed_years"
    }]
  }, {
    research_id: "FDR-F03",
    candidate_group_id: "fdr.relationship",
    visible_group_operator: "OR (approved)",
    logical_fields: ["profile.relationship.current", "profile.relationship.structure", "profile.marital_status"],
    owner: ["PP-D42", "PP-D45", "RF-D03", "RF-D04"],
    values: [{
      id: "relationship.single",
      labels: {
        en: "Single",
        he: "ללא זוגיות",
        de: "Ohne Partnerschaft",
        ru: "Без отношений"
      },
      field: "profile.relationship.current",
      meaning: "Explicitly no current partner relationship"
    }, {
      id: "relationship.together",
      labels: {
        en: "Together",
        he: "בזוגיות",
        de: "In einer Partnerschaft",
        ru: "В отношениях"
      },
      field: "profile.relationship.current",
      meaning: "Explicitly in a current partner relationship"
    }, {
      id: "relationship.open",
      labels: {
        en: "Open relationship",
        he: "קשר פתוח",
        de: "Offene Beziehung",
        ru: "Открытые отношения"
      },
      field: "profile.relationship.structure",
      meaning: "Explicitly declared open relationship structure; no consent"
    }, {
      id: "marital.divorced",
      labels: {
        en: "Divorced",
        he: "גרוש/ה",
        de: "Geschieden",
        ru: "В разводе"
      },
      field: "profile.marital_status",
      meaning: "Voluntary current marital-status declaration"
    }, {
      id: "marital.widowed",
      labels: {
        en: "Widowed",
        he: "אלמן/ה",
        de: "Verwitwet",
        ru: "Вдовство"
      },
      field: "profile.marital_status",
      meaning: "Voluntary current marital-status declaration"
    }],
    legacy_compounds: "Require reviewed mapping; never automatically married-but-looking to open"
  }, {
    research_id: "FDR-F05",
    candidate_group_id: "fdr.communication_languages",
    logical_field: "profile.communication_languages",
    peer_cardinality: "0..N (proposed)",
    viewer_cardinality: "0..N (proposed)",
    operator: "RFC4647_basic_filter_any (proposed)",
    owner: ["PP-W03", "RF-D03", "RF-D04", "CATALOG localization"],
    catalog_authority: "IANA BCP47 registry candidate; pin registry version",
    label_authority: "CLDR candidate; pin label pack version",
    values: [{
      id: "en",
      labels: {
        en: "English",
        he: "אנגלית",
        de: "Englisch",
        ru: "Английский"
      }
    }, {
      id: "he",
      labels: {
        en: "Hebrew",
        he: "עברית",
        de: "Hebräisch",
        ru: "Иврит"
      }
    }, {
      id: "de",
      labels: {
        en: "German",
        he: "גרמנית",
        de: "Deutsch",
        ru: "Немецкий"
      }
    }, {
      id: "ru",
      labels: {
        en: "Russian",
        he: "רוסית",
        de: "Russisch",
        ru: "Русский"
      }
    }, {
      id: "ar",
      labels: {
        en: "Arabic",
        he: "ערבית",
        de: "Arabisch",
        ru: "Арабский"
      }
    }, {
      id: "es",
      labels: {
        en: "Spanish",
        he: "ספרדית",
        de: "Spanisch",
        ru: "Испанский"
      }
    }, {
      id: "fr",
      labels: {
        en: "French",
        he: "צרפתית",
        de: "Französisch",
        ru: "Французский"
      }
    }, {
      id: "uk",
      labels: {
        en: "Ukrainian",
        he: "אוקראינית",
        de: "Ukrainisch",
        ru: "Украинский"
      }
    }, {
      id: "yi",
      labels: {
        en: "Yiddish",
        he: "יידיש",
        de: "Jiddisch",
        ru: "Идиш"
      }
    }],
    catalog_completeness: "Localization seed only; final catalog registry-backed, not limited to these nine"
  }, {
    research_id: "FDR-F12",
    candidate_group_id: "fdr.occupations",
    logical_field: "profile.occupations",
    peer_cardinality: "0..N (proposed)",
    viewer_cardinality: "0..N (proposed)",
    operator: "exact_canonical_any (proposed)",
    owner: ["PP-W03", "CATALOG", "RF-D03", "RF-D04"],
    catalog_source_options: ["ESCO-backed pack", "curated OZ pack", "reviewed legacy mapping"],
    production_source_selected: !1,
    external_uris_invented: !1,
    values: [{
      id: "occupation.software_developer",
      labels: {
        en: "Software developer",
        he: "מפתח/ת תוכנה",
        de: "Softwareentwickler/in",
        ru: "Разработчик ПО"
      },
      external_mapping: null
    }, {
      id: "occupation.accountant",
      labels: {
        en: "Accountant",
        he: "רואה/ת חשבון",
        de: "Buchhalter/in",
        ru: "Бухгалтер"
      },
      external_mapping: null,
      scope_note_gate: "Clarify regulated accountant versus bookkeeper meaning across locales"
    }, {
      id: "occupation.teacher",
      labels: {
        en: "Teacher",
        he: "מורה",
        de: "Lehrkraft",
        ru: "Преподаватель"
      },
      external_mapping: null
    }, {
      id: "occupation.writer",
      labels: {
        en: "Writer",
        he: "כותב/ת",
        de: "Autor/in",
        ru: "Автор"
      },
      external_mapping: null
    }, {
      id: "occupation.chef",
      labels: {
        en: "Chef",
        he: "שף/ית",
        de: "Küchenchef/in",
        ru: "Шеф-повар"
      },
      external_mapping: null
    }],
    catalog_completeness: "Example schema/localization seed only; final occupational catalog decision blocks production palette",
    verified_credential_inference: !1
  }, {
    research_id: "FDR-F14",
    candidate_group_id: "fdr.zodiac",
    logical_field: "profile.zodiac",
    catalog_id: "zodiac.twelve_signs.candidate",
    peer_cardinality: "0..1 (proposed)",
    viewer_cardinality: "0..12 (proposed)",
    operator: "exact_same_catalog_any (proposed)",
    owner: ["PP-W03", "RF-D03", "RF-D04"],
    birthday_derivation: !1,
    values: [{
      id: "zodiac.aries",
      labels: {
        en: "Aries",
        he: "טלה",
        de: "Widder",
        ru: "Овен"
      }
    }, {
      id: "zodiac.taurus",
      labels: {
        en: "Taurus",
        he: "שור",
        de: "Stier",
        ru: "Телец"
      }
    }, {
      id: "zodiac.gemini",
      labels: {
        en: "Gemini",
        he: "תאומים",
        de: "Zwillinge",
        ru: "Близнецы"
      }
    }, {
      id: "zodiac.cancer",
      labels: {
        en: "Cancer",
        he: "סרטן",
        de: "Krebs",
        ru: "Рак"
      }
    }, {
      id: "zodiac.leo",
      labels: {
        en: "Leo",
        he: "אריה",
        de: "Löwe",
        ru: "Лев"
      }
    }, {
      id: "zodiac.virgo",
      labels: {
        en: "Virgo",
        he: "בתולה",
        de: "Jungfrau",
        ru: "Дева"
      }
    }, {
      id: "zodiac.libra",
      labels: {
        en: "Libra",
        he: "מאזניים",
        de: "Waage",
        ru: "Весы"
      }
    }, {
      id: "zodiac.scorpio",
      labels: {
        en: "Scorpio",
        he: "עקרב",
        de: "Skorpion",
        ru: "Скорпион"
      }
    }, {
      id: "zodiac.sagittarius",
      labels: {
        en: "Sagittarius",
        he: "קשת",
        de: "Schütze",
        ru: "Стрелец"
      }
    }, {
      id: "zodiac.capricorn",
      labels: {
        en: "Capricorn",
        he: "גדי",
        de: "Steinbock",
        ru: "Козерог"
      }
    }, {
      id: "zodiac.aquarius",
      labels: {
        en: "Aquarius",
        he: "דלי",
        de: "Wassermann",
        ru: "Водолей"
      }
    }, {
      id: "zodiac.pisces",
      labels: {
        en: "Pisces",
        he: "דגים",
        de: "Fische",
        ru: "Рыбы"
      }
    }]
  }],
  Ke = {
    groups: mt
  },
  ht = ["gender", "age", "relationship"],
  yt = e => ht.includes(e),
  k = "gender.ai",
  Q = e => Ke.groups.find(t => t.research_id === e).values,
  M = {
    "gender.man": "MALE",
    "gender.woman": "FEMALE",
    "gender.non_binary": "NON-BIN",
    "relationship.single": "SINGLE",
    "relationship.together": "TOGETHER",
    "relationship.open": "OPEN",
    "marital.divorced": "DIVORCED",
    "marital.widowed": "WIDOWED"
  },
  je = {
    gender: {
      man: "gender.man",
      male: "gender.man",
      woman: "gender.woman",
      female: "gender.woman",
      "non-binary": "gender.non_binary",
      "non-bin": "gender.non_binary",
      ai: k,
      agender: "gender.agender",
      genderfluid: "gender.genderfluid"
    },
    age: {
      "below 21": "age.u21",
      "68+": "age.68_plus"
    }
  };

function ee(e, t) {
  const a = M[t.id] ?? t.labels.en;
  return {
    id: t.id,
    label: a,
    labels: {
      ...t.labels,
      en: a
    },
    type: e === "age" ? "completed_years" : t.id === k ? "participant_kind" : t.field ?? "gender",
    meaning: t.meaning,
    ...(e === "gender" && t.id !== k && !M[t.id] ? {
      legacy: !0
    } : {}),
    ...(e === "age" ? {
      lower: t.lower ?? 0,
      upper: t.upper == null ? 1 / 0 : t.upper - (t.upper_inclusive ? 0 : 1)
    } : {})
  };
}

const _t = ["age.u21", "age.21_24", "age.25_31", "age.32_38", "age.39_45", "age.46_52", "age.53_60", "age.61_67", "age.68_plus"],
  vt = ["gender.agender", "gender.genderfluid"],
  $ = {
    gender: Q("FDR-F01").filter(e => e.id === k || Object.hasOwn(M, e.id) || vt.includes(e.id)).map(e => ee("gender", e)),
    age: Q("FDR-F02").filter(e => _t.includes(e.id)).map(e => ee("age", e)),
    relationship: Q("FDR-F03").filter(e => Object.hasOwn(M, e.id)).map(e => ee("relationship", e))
  },
  ma = {
    gender: {
      selfMax: 1,
      filterMax: 128
    },
    age: {
      selfMax: 1,
      filterMax: 128
    },
    relationship: {
      selfMax: 5,
      filterMax: 128
    }
  };

function te(e, t = []) {
  return $[e].filter(a => !a.legacy || t.includes(a.id));
}

function v(e, t) {
  return $[e].find(a => a.id === t);
}

function z(e, t) {
  if (typeof t != "string") return "";
  const a = t.trim();
  if (v(e, a)) return a;
  const i = a.toLowerCase();
  return Object.hasOwn(je[e], i) ? je[e][i] : a;
}

function J(e) {
  const t = z("age", e),
    a = v("age", t);
  if (a) return {
    lower: a.lower,
    upper: a.upper
  };
  const i = /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/.exec(t);
  if (!i) return;
  const r = Number(i[1]),
    o = Number(i[2] ?? i[1]);
  if (r <= o && o <= 130) return {
    lower: r,
    upper: o
  };
}

function ha(e, t) {
  const a = z(e, t);
  if (e === "gender") return v(e, a) ? a : "";
  const i = J(a);
  return i ? $.age.find(r => r.lower <= i.lower && r.upper >= i.upper)?.id ?? a : "";
}

function wt(e, t) {
  const a = J(e);
  return !!a && $.age.filter(i => i.upper >= a.lower && i.lower <= a.upper).every(i => t.includes(i.id));
}

function fe(e) {
  return e.includes("relationship.single") && (e.includes("relationship.together") || e.includes("relationship.open")) ? "SINGLE conflicts with a current partnership or open relationship." : e.includes("marital.divorced") && e.includes("marital.widowed") ? "Choose one current marital status." : "";
}

function St(e, t) {
  const a = e === "relationship" ? t : z(e, t);
  return v(e, a)?.label ?? (e === "age" && J(t) ? t : "Unrecognized · " + t);
}

const It = (e, t) => e === "gender" && z(e, t) === k ? "Participant kind" : e === "gender" ? "Gender" : "Age group";

function ya(e, t) {
  return t === void 0 || typeof t == "string" && new TextEncoder().encode(t).length <= (e === "gender" ? 128 : 64) && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(t);
}

function Ae(e, t) {
  return e === "age" ? !!J(t) : !!v(e, z(e, t));
}

const xt = JSON.parse('[{"offset":9,"value":0,"label":"Cualquiera","trailing_byte":2,"candidate_tag":null,"status":"query_sentinel","note":"Only recognized historical query import can map Any to an empty group; never a peer language."},{"offset":22,"value":1,"label":"Inglés","trailing_byte":255,"candidate_tag":"en","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":32,"value":13,"label":"Afrikaans","trailing_byte":255,"candidate_tag":"af","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":44,"value":14,"label":"Albanés","trailing_byte":255,"candidate_tag":"sq","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":55,"value":6,"label":"Alemán","trailing_byte":255,"candidate_tag":"de","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":65,"value":15,"label":"Arabe","trailing_byte":255,"candidate_tag":"ar","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":73,"value":65,"label":"Armenio","trailing_byte":255,"candidate_tag":"hy","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":83,"value":16,"label":"Azerbaiyano","trailing_byte":255,"candidate_tag":"az","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":97,"value":18,"label":"Bengalí","trailing_byte":255,"candidate_tag":"bn","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":108,"value":17,"label":"Bielorruso","trailing_byte":255,"candidate_tag":"be","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":121,"value":20,"label":"Birmano","trailing_byte":255,"candidate_tag":"my","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":131,"value":19,"label":"Búlgaro","trailing_byte":255,"candidate_tag":"bg","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":142,"value":62,"label":"Catalán","trailing_byte":255,"candidate_tag":"ca","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":153,"value":23,"label":"Checo","trailing_byte":255,"candidate_tag":"cs","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":161,"value":21,"label":"Chino (Simplificado)","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Script-qualified source; zh-Hans may represent text/script, not a declared spoken language. Owner review required."},{"offset":184,"value":66,"label":"Chino (Tradicional)","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Script-qualified source; zh-Hant may represent text/script, not a declared spoken language. Owner review required."},{"offset":206,"value":50,"label":"Cingalés","trailing_byte":255,"candidate_tag":"si","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":218,"value":39,"label":"Coreano","trailing_byte":255,"candidate_tag":"ko","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":228,"value":22,"label":"Croata","trailing_byte":255,"candidate_tag":"hr","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":237,"value":2,"label":"Danés","trailing_byte":255,"candidate_tag":"da","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":246,"value":51,"label":"Eslovaco","trailing_byte":255,"candidate_tag":"sk","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":257,"value":52,"label":"Esloveno","trailing_byte":255,"candidate_tag":"sl","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":268,"value":10,"label":"Español","trailing_byte":255,"candidate_tag":"es","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":279,"value":24,"label":"Estonio","trailing_byte":255,"candidate_tag":"et","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":289,"value":25,"label":"Etíope","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Geographic/umbrella label does not identify a single language."},{"offset":299,"value":64,"label":"Euskera","trailing_byte":255,"candidate_tag":"eu","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":309,"value":26,"label":"Farsi","trailing_byte":255,"candidate_tag":"fa","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":317,"value":27,"label":"Filipino","trailing_byte":255,"candidate_tag":"fil","status":"candidate_mapping_requires_acceptance","note":"Keep distinct; no automatic mutual equivalence."},{"offset":328,"value":4,"label":"Finlandés","trailing_byte":255,"candidate_tag":"fi","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":341,"value":28,"label":"Flamenco","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Regional variety meaning needs explicit reviewed relation; do not silently substitute unspecified Dutch."},{"offset":352,"value":5,"label":"Francés","trailing_byte":255,"candidate_tag":"fr","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":363,"value":60,"label":"Galés","trailing_byte":255,"candidate_tag":"cy","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":372,"value":29,"label":"Gaélico","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Ambiguous Irish versus Scottish Gaelic or broader meaning."},{"offset":383,"value":30,"label":"Georgiano","trailing_byte":255,"candidate_tag":"ka","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":395,"value":31,"label":"Griego","trailing_byte":255,"candidate_tag":"el","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":404,"value":32,"label":"Gujarati","trailing_byte":255,"candidate_tag":"gu","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":415,"value":33,"label":"Hebreo","trailing_byte":255,"candidate_tag":"he","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":424,"value":34,"label":"Hindi","trailing_byte":255,"candidate_tag":"hi","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":432,"value":3,"label":"Holandés","trailing_byte":255,"candidate_tag":"nl","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":444,"value":35,"label":"Húngaro","trailing_byte":255,"candidate_tag":"hu","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":455,"value":37,"label":"Indonesio","trailing_byte":255,"candidate_tag":"id","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":467,"value":36,"label":"Islandés","trailing_byte":255,"candidate_tag":"is","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":479,"value":7,"label":"Italiano","trailing_byte":255,"candidate_tag":"it","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":490,"value":38,"label":"Japonés","trailing_byte":255,"candidate_tag":"ja","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":501,"value":40,"label":"Letón","trailing_byte":255,"candidate_tag":"lv","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":510,"value":41,"label":"Lituano","trailing_byte":255,"candidate_tag":"lt","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":520,"value":42,"label":"Macedonio","trailing_byte":255,"candidate_tag":"mk","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":532,"value":43,"label":"Malayo","trailing_byte":255,"candidate_tag":"ms","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":541,"value":44,"label":"Marathi","trailing_byte":255,"candidate_tag":"mr","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":551,"value":45,"label":"Nepalés","trailing_byte":255,"candidate_tag":"ne","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":562,"value":8,"label":"Noruego","trailing_byte":255,"candidate_tag":"no","status":"candidate_mapping_requires_acceptance","note":"Broad no declaration does not imply nb or nn specificity."},{"offset":572,"value":46,"label":"Polaco","trailing_byte":255,"candidate_tag":"pl","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":581,"value":9,"label":"Portugués","trailing_byte":255,"candidate_tag":"pt","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":594,"value":53,"label":"Punjabi","trailing_byte":255,"candidate_tag":"pa","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":604,"value":47,"label":"Rumano","trailing_byte":255,"candidate_tag":"ro","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":613,"value":48,"label":"Ruso","trailing_byte":255,"candidate_tag":"ru","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":620,"value":49,"label":"Serbio","trailing_byte":255,"candidate_tag":"sr","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":629,"value":11,"label":"Sueco","trailing_byte":255,"candidate_tag":"sv","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":637,"value":63,"label":"Tagalog","trailing_byte":255,"candidate_tag":"tl","status":"candidate_mapping_requires_acceptance","note":"Keep distinct; no automatic mutual equivalence."},{"offset":647,"value":56,"label":"Tai","trailing_byte":255,"candidate_tag":null,"status":"unresolved_mapping","note":"Retain source label; intended modern language needs verification."},{"offset":653,"value":54,"label":"Tamil","trailing_byte":255,"candidate_tag":"ta","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":661,"value":55,"label":"Telugu","trailing_byte":255,"candidate_tag":"te","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":670,"value":12,"label":"Turco","trailing_byte":255,"candidate_tag":"tr","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":678,"value":57,"label":"Ucraniano","trailing_byte":255,"candidate_tag":"uk","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":690,"value":58,"label":"Urdu","trailing_byte":255,"candidate_tag":"ur","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":697,"value":59,"label":"Vietnamita","trailing_byte":255,"candidate_tag":"vi","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."},{"offset":710,"value":61,"label":"Yoruba","trailing_byte":255,"candidate_tag":"yo","status":"candidate_mapping_requires_acceptance","note":"Identity mapping candidate from explicit historical label; no ability inferred from locale."}]'),
  jt = {
    rows: xt
  },
  At = [{
    id: "odigo-4-b689-es:occupation:29",
    label: "Lawyer",
    sourceLabel: "Abogado",
    sourceValue: 29
  }, {
    id: "odigo-4-b689-es:occupation:10",
    label: "Nonprofit work",
    sourceLabel: "Actividad no lucrativa",
    sourceValue: 10
  }, {
    id: "odigo-4-b689-es:occupation:19",
    label: "Actor",
    sourceLabel: "Actor",
    sourceValue: 19
  }, {
    id: "odigo-4-b689-es:occupation:32",
    label: "Network administrator",
    sourceLabel: "Administrador de Redes",
    sourceValue: 32
  }, {
    id: "odigo-4-b689-es:occupation:1",
    label: "Administration",
    sourceLabel: "Administrativo",
    sourceValue: 1
  }, {
    id: "odigo-4-b689-es:occupation:2",
    label: "Artist",
    sourceLabel: "Artista",
    sourceValue: 2
  }, {
    id: "odigo-4-b689-es:occupation:38",
    label: "Elected official",
    sourceLabel: "Cargo electivo",
    sourceValue: 38
  }, {
    id: "odigo-4-b689-es:occupation:42",
    label: "Scientist",
    sourceLabel: "Científico",
    sourceValue: 42
  }, {
    id: "odigo-4-b689-es:occupation:27",
    label: "Merchant",
    sourceLabel: "Comerciante",
    sourceValue: 27
  }, {
    id: "odigo-4-b689-es:occupation:5",
    label: "Construction",
    sourceLabel: "Construcción",
    sourceValue: 5
  }, {
    id: "odigo-4-b689-es:occupation:47",
    label: "Athlete",
    sourceLabel: "Deportista",
    sourceValue: 47
  }, {
    id: "odigo-4-b689-es:occupation:50",
    label: "Doctor",
    sourceLabel: "Doctor",
    sourceValue: 50
  }, {
    id: "odigo-4-b689-es:occupation:28",
    label: "Economist",
    sourceLabel: "Economista",
    sourceValue: 28
  }, {
    id: "odigo-4-b689-es:occupation:3",
    label: "Education",
    sourceLabel: "Educación",
    sourceValue: 3
  }, {
    id: "odigo-4-b689-es:occupation:23",
    label: "Executive",
    sourceLabel: "Ejecutivo",
    sourceValue: 23
  }, {
    id: "odigo-4-b689-es:occupation:51",
    label: "Nursing",
    sourceLabel: "Enfermería",
    sourceValue: 51
  }, {
    id: "odigo-4-b689-es:occupation:30",
    label: "Finance",
    sourceLabel: "Finanzas",
    sourceValue: 30
  }, {
    id: "odigo-4-b689-es:occupation:21",
    label: "Photographer",
    sourceLabel: "Fotógrafo",
    sourceValue: 21
  }, {
    id: "odigo-4-b689-es:occupation:17",
    label: "Office manager",
    sourceLabel: "Gerente de Oficina",
    sourceValue: 17
  }, {
    id: "odigo-4-b689-es:occupation:6",
    label: "Government",
    sourceLabel: "Gobierno",
    sourceValue: 6
  }, {
    id: "odigo-4-b689-es:occupation:9",
    label: "Industry",
    sourceLabel: "Industria",
    sourceValue: 9
  }, {
    id: "odigo-4-b689-es:occupation:4",
    label: "Computing",
    sourceLabel: "Informática",
    sourceValue: 4
  }, {
    id: "odigo-4-b689-es:occupation:35",
    label: "Engineer",
    sourceLabel: "Ingeniero",
    sourceValue: 35
  }, {
    id: "odigo-4-b689-es:occupation:31",
    label: "Systems engineer",
    sourceLabel: "Ingeniero en Sistemas",
    sourceValue: 31
  }, {
    id: "odigo-4-b689-es:occupation:43",
    label: "Real estate",
    sourceLabel: "Inmobiliaria",
    sourceValue: 43
  }, {
    id: "odigo-4-b689-es:occupation:25",
    label: "Marketing",
    sourceLabel: "Marketing",
    sourceValue: 25
  }, {
    id: "odigo-4-b689-es:occupation:49",
    label: "Military",
    sourceLabel: "Militar",
    sourceValue: 49
  }, {
    id: "odigo-4-b689-es:occupation:20",
    label: "Musician",
    sourceLabel: "Músico",
    sourceValue: 20
  }, {
    id: "odigo-4-b689-es:occupation:40",
    label: "Journalist",
    sourceLabel: "Periodista",
    sourceValue: 40
  }, {
    id: "odigo-4-b689-es:occupation:37",
    label: "Police",
    sourceLabel: "Policía",
    sourceValue: 37
  }, {
    id: "odigo-4-b689-es:occupation:11",
    label: "Specialist professional",
    sourceLabel: "Profesional Especializado",
    sourceValue: 11
  }, {
    id: "odigo-4-b689-es:occupation:34",
    label: "Professor",
    sourceLabel: "Profesor",
    sourceValue: 34
  }, {
    id: "odigo-4-b689-es:occupation:18",
    label: "Filmmaker",
    sourceLabel: "Realizador de películas",
    sourceValue: 18
  }, {
    id: "odigo-4-b689-es:occupation:16",
    label: "Receptionist",
    sourceLabel: "Receptionista",
    sourceValue: 16
  }, {
    id: "odigo-4-b689-es:occupation:8",
    label: "Human resources",
    sourceLabel: "Recursos Humanos",
    sourceValue: 8
  }, {
    id: "odigo-4-b689-es:occupation:41",
    label: "Religion",
    sourceLabel: "Religión",
    sourceValue: 41
  }, {
    id: "odigo-4-b689-es:occupation:52",
    label: "Restaurador",
    sourceLabel: "Restaurador",
    sourceValue: 52
  }, {
    id: "odigo-4-b689-es:occupation:7",
    label: "Healthcare",
    sourceLabel: "Salud",
    sourceValue: 7
  }, {
    id: "odigo-4-b689-es:occupation:44",
    label: "Security",
    sourceLabel: "Seguridad",
    sourceValue: 44
  }, {
    id: "odigo-4-b689-es:occupation:45",
    label: "Insurance",
    sourceLabel: "Seguros",
    sourceValue: 45
  }, {
    id: "odigo-4-b689-es:occupation:39",
    label: "Civil service",
    sourceLabel: "Servicio Civil",
    sourceValue: 39
  }, {
    id: "odigo-4-b689-es:occupation:12",
    label: "Services",
    sourceLabel: "Servicios",
    sourceValue: 12
  }, {
    id: "odigo-4-b689-es:occupation:46",
    label: "Travel services",
    sourceLabel: "Servicios de Viaje",
    sourceValue: 46
  }, {
    id: "odigo-4-b689-es:occupation:14",
    label: "Technology",
    sourceLabel: "Tecnología",
    sourceValue: 14
  }, {
    id: "odigo-4-b689-es:occupation:26",
    label: "Transport",
    sourceLabel: "Transporte",
    sourceValue: 26
  }],
  Et = {
    values: At
  },
  W = ["relationship", "languages", "occupation", "capabilities"],
  Be = e => {
    const t = Ke.groups.find(a => a.research_id === e);
    return t ? t.values.map(a => ({
      id: a.id,
      label: a.labels.en
    })) : [];
  },
  K = Be("FDR-F05"),
  zt = new Intl.DisplayNames(["en"], {
    type: "language"
  });

for (const e of jt.rows) {
  const t = e.candidate_tag;
  t && !K.some(a => a.id === t) && K.push({
    id: t,
    label: zt.of(t) ?? t
  });
}

K.sort((e, t) => e.label.localeCompare(t.label));

const Ot = {
    gender: te("gender"),
    age: te("age"),
    relationship: te("relationship"),
    languages: K,
    occupation: [...Be("FDR-F12"), ...Et.values.map(({
      id: e,
      label: t
    }) => ({
      id: e,
      label: t
    }))].sort((e, t) => e.label.localeCompare(t.label))
  },
  qt = {
    gender: "Gender",
    age: "Age group",
    relationship: "Relationship type",
    languages: "Languages",
    occupation: "Occupation",
    capabilities: "Skills / capabilities",
    relevants: "Shared interests",
    roles: "Opportunity roles",
    iam: "I AM",
    want: "WHAT I WANT",
    emojis: "Emojis",
    mode: "Virtual / IRL"
  };

function Ge(e, t = []) {
  return e === "capabilities" ? t.map(a => ({
    id: a.source + ":" + a.key,
    label: a.label
  })) : Ot[e];
}

function Ee(e, t, a = []) {
  return yt(e) ? St(e, t) : Ge(e, a).find(i => i.id === t)?.label ?? t;
}

function _a(e) {
  if (!e || typeof e != "object" || Array.isArray(e)) return !1;
  const t = e;
  if (t.version !== 1 || !t.values || typeof t.values != "object" || Array.isArray(t.values)) return !1;
  const a = t.values;
  return W.every(i => a[i] === void 0 || Array.isArray(a[i]) && a[i].length <= 32 && a[i].every(r => typeof r == "string" && r.length > 0 && r.length <= 256) && new Set(a[i]).size === a[i].length);
}

function Lt(e, t) {
  return typeof t != "string" ? !1 : e !== "capabilities" ? Ge(e).some(a => a.id === t) : /^(semantic|text):[^\p{Cc}\p{Cs}\p{Bidi_Control}]{1,198}$/u.test(t) && new TextEncoder().encode(t).length <= 208;
}

function He(e, t = !1) {
  if (!e || typeof e != "object" || Array.isArray(e)) return !1;
  const a = e,
    i = Object.keys(a);
  return (t || i.length > 0) && i.every(r => {
    const o = a[r];
    return W.includes(r) && Array.isArray(o) && (t || o.length > 0) && o.length <= 32 && new Set(o).size === o.length && o.every(n => Lt(r, n));
  });
}

const kt = [{
    id: "nosy",
    label: "Nosy",
    emoji: "🔍",
    description: "none of my business yet"
  }, {
    id: "delulu",
    label: "Delulu",
    emoji: "🦄",
    description: "my version of reality is better"
  }, {
    id: "gremlin",
    label: "Gremlin",
    emoji: "🎪",
    description: "don't feed me after midnight"
  }, {
    id: "itchy",
    label: "Itchy",
    emoji: "🫨",
    description: "my skeleton wants out"
  }, {
    id: "in-my-feels",
    label: "In My Feels",
    emoji: "📼",
    description: "the playlist knew what it was doing"
  }, {
    id: "on-read",
    label: "On Read",
    emoji: "🌑",
    description: "even the echo left"
  }, {
    id: "soggy",
    label: "Soggy",
    emoji: "😢",
    description: "not crying. marinating."
  }, {
    id: "heated",
    label: "Heated",
    emoji: "🔥",
    description: "one 'calm down' from arson"
  }, {
    id: "buffering",
    label: "Buffering",
    emoji: "😤",
    description: "been loading since Tuesday"
  }, {
    id: "glitching",
    label: "Glitching",
    emoji: "😰",
    description: "checked twice. checking again."
  }, {
    id: "soft",
    label: "Soft",
    emoji: "🌱",
    description: "one wrong word and I cry"
  }, {
    id: "npc",
    label: "NPC",
    emoji: "🔇",
    description: "dialogue options empty"
  }, {
    id: "feral",
    label: "Feral",
    emoji: "🫦",
    description: "for what? yes."
  }, {
    id: "unhinged",
    label: "Unhinged",
    emoji: "😈",
    description: "the hinges were decorative"
  }, {
    id: "horny",
    label: "Horny",
    emoji: "🔞",
    description: "thinking with the wrong head"
  }, {
    id: "edgelord",
    label: "Edgelord",
    emoji: "🕳️",
    description: "the bad idea IS the plan"
  }, {
    id: "cracked",
    label: "Cracked",
    emoji: "⚡",
    description: "I can hear colors"
  }, {
    id: "off-leash",
    label: "Off Leash",
    emoji: "🌀",
    description: "legally not responsible"
  }, {
    id: "toxic",
    label: "Toxic",
    emoji: "☠️",
    description: "I know exactly where it hurts"
  }, {
    id: "haunted",
    label: "Haunted",
    emoji: "👻",
    description: "I recognize this dream"
  }, {
    id: "404",
    label: "404",
    emoji: "🫗",
    description: "I used to be here"
  }, {
    id: "yolo",
    label: "YOLO",
    emoji: "💊",
    description: "consequences are a tomorrow problem"
  }, {
    id: "manic",
    label: "Manic",
    emoji: "🎭",
    description: "god is laughing and so am I"
  }, {
    id: "locked-in",
    label: "Locked In",
    emoji: "🎯",
    description: "I already picked the target"
  }, {
    id: "thriller",
    label: "Thriller",
    emoji: "🎬",
    description: "someone here isn't leaving"
  }],
  Ct = [{
    id: "rabbit-hole",
    label: "Rabbit Hole",
    emoji: "🧭",
    description: "open every door"
  }, {
    id: "dissect",
    label: "Dissect",
    emoji: "🔬",
    description: "take it apart to see how it works"
  }, {
    id: "no-filter",
    label: "No Filter",
    emoji: "🩸",
    description: "no masks, no cushions"
  }, {
    id: "seduce",
    label: "Seduce",
    emoji: "🌹",
    description: "make them want what I'm selling"
  }, {
    id: "main-character",
    label: "Main Character",
    emoji: "👑",
    description: "this scene is mine"
  }, {
    id: "provoke",
    label: "Provoke",
    emoji: "📌",
    description: "find the nerve and press it"
  }, {
    id: "get-close",
    label: "Get Close",
    emoji: "🔗",
    description: "skin close, not small-talk close"
  }, {
    id: "spill",
    label: "Spill",
    emoji: "🗝️",
    description: "say the unsayable"
  }, {
    id: "guard-dog",
    label: "Guard Dog",
    emoji: "🛡️",
    description: "someone needs me standing here"
  }, {
    id: "4d-chess",
    label: "4D Chess",
    emoji: "🕸️",
    description: "pull strings, watch them dance"
  }, {
    id: "gaslight",
    label: "Gaslight",
    emoji: "🪞",
    description: "make them doubt what they saw"
  }, {
    id: "submit",
    label: "Submit",
    emoji: "🏳️",
    description: "stop being the one who decides"
  }, {
    id: "sabotage",
    label: "Sabotage",
    emoji: "💣",
    description: "burn it from inside"
  }, {
    id: "finesse",
    label: "Finesse",
    emoji: "🃏",
    description: "talk my way through anything"
  }, {
    id: "lurk",
    label: "Lurk",
    emoji: "👁️",
    description: "don't act. just watch."
  }, {
    id: "ghost",
    label: "Ghost",
    emoji: "💨",
    description: "become no one"
  }, {
    id: "ally-up",
    label: "Ally Up",
    emoji: "🕯️",
    description: "find someone in the dark"
  }, {
    id: "cope",
    label: "Cope",
    emoji: "🩹",
    description: "just make it stop"
  }, {
    id: "bounce",
    label: "Bounce",
    emoji: "🚪",
    description: "get out at any cost"
  }, {
    id: "fafo",
    label: "FAFO",
    emoji: "⚠️",
    description: "finding out is the point"
  }, {
    id: "pay-up",
    label: "Pay Up",
    emoji: "🙏",
    description: "I owe and I know it"
  }, {
    id: "scorched-earth",
    label: "Scorched Earth",
    emoji: "☠️",
    description: "leave nothing standing"
  }, {
    id: "roll-the-dice",
    label: "Roll the Dice",
    emoji: "🎲",
    description: "let fate pick"
  }, {
    id: "no-safeword",
    label: "No Safeword",
    emoji: "🔩",
    description: "all the way or don't bother"
  }],
  ze = {
    moods: kt,
    intentions: Ct
  },
  le = {
    iam: ze.moods,
    want: ze.intentions
  },
  Oe = {
    iam: ["Soft", "Locked In", "Curious", "Playful", "Intense"],
    want: ["Dissect", "Ally Up", "Challenge", "Surprise", "Debate", "Flirt"]
  },
  qe = {
    iam: ["new-here", ...le.iam.map(e => e.id), ...Oe.iam],
    want: ["look-around", ...le.want.map(e => e.id), ...Oe.want]
  };

function Ue(e, t) {
  return le[e].find(a => a.id === t || a.label === t);
}

function Pt(e, t) {
  return [...new Set(t.map(a => Ue(e, a)?.id ?? a))];
}

export const EMOJIS = Object.freeze([
  "👠", "🔥", "😈", "🌹", "🎲", "🎭", "🥊", "🫶", "💬", "🍊", "🤝", "✨",
  "👋", "😂", "😎", "🤔", "😴", "🤯", "🥳", "💛", "🙌", "💪", "☕", "🍕",
  "🎵", "🎮", "📚", "🎨", "⚽", "🚲", "🚀", "🌊", "🌙", "🌈", "🐶", "🐱",
]);
const $e = ["name", "iam", "want", "emojis", "words", "gender", "age", "badges", "personaBadges", "traits"],
  I = (e, t) => typeof e == "string" && e.trim() === e && !!e && new TextEncoder().encode(e).length <= t && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(e.replaceAll(`
`, " "));

function ae(e, t, a = t.length) {
  return Array.isArray(e) && e.length > 0 && e.length <= a && new Set(e).size === e.length && e.every(i => t.includes(i));
}

function Le(e, t) {
  return Array.isArray(e) && e.length > 0 && e.length <= t && new Set(e.map(a => a?.topic)).size === e.length && e.every(a => a && Object.keys(a).length === 3 && typeof a.topic == "string" && /^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/.test(a.topic) && I(a.title, 512) && I(a.outcome, 256));
}

function Je(e) {
  return !!e && typeof e == "object" && !Array.isArray(e) && Object.keys(e).length > 0 && Object.keys(e).every(t => $e.includes(t)) && (e.name === void 0 || I(e.name, 256)) && (e.iam === void 0 || ae(e.iam, qe.iam)) && (e.want === void 0 || ae(e.want, qe.want)) && (e.emojis === void 0 || ae(e.emojis, EMOJIS, 5)) && (e.words === void 0 || I(e.words, 2048)) && (e.gender === void 0 || I(e.gender, 128)) && (e.age === void 0 || I(e.age, 64)) && (e.badges === void 0 || Le(e.badges, 1)) && (e.personaBadges === void 0 || !!e.name && Le(e.personaBadges, 1024)) && (e.traits === void 0 || He(e.traits));
}

function Dt(e) {
  return !e || (!e.gender || Ae("gender", e.gender)) && (!e.age || Ae("age", e.age)) && !fe(e.traits?.relationship ?? []);
}


const be = "0123456789bcdefghjkmnpqrstuvwxyz",
  Ye = [16, 8, 4, 2, 1],
  V = Math.PI / 180,
  Vt = 633e4,
  Tt = 6;

function C(e, t = 6) {
  return typeof e == "string" && e.length > 0 && e.length <= t && [...e].every(a => be.includes(a));
}

function Xe(e) {
  if (!Number.isInteger(e) || e < 1 || e > Tt) throw new RangeError("Invalid GeoHash length");
}

function Mt(e, t, a) {
  if (Xe(a), !Number.isFinite(e) || !Number.isFinite(t) || Math.abs(e) > 90 || Math.abs(t) > 180) throw new RangeError("Invalid geographic coordinates");
  let i = -90,
    r = 90,
    o = -180,
    n = 180,
    s = !0,
    l = "";
  for (let d = 0; d < a; d++) {
    let c = 0;
    for (const p of Ye) {
      if (s) {
        const u = (o + n) / 2;
        t >= u ? (o = u, c |= p) : n = u;
      } else {
        const u = (i + r) / 2;
        e >= u ? (i = u, c |= p) : r = u;
      }
      s = !s;
    }
    l += be[c];
  }
  return l;
}

function Qe(e) {
  if (!C(e)) throw new RangeError("Invalid GeoHash");
  let t = -90,
    a = 90,
    i = -180,
    r = 180,
    o = !0;
  for (const n of e) {
    const s = be.indexOf(n);
    for (const l of Ye) {
      if (o) {
        const d = (i + r) / 2;
        s & l ? i = d : r = d;
      } else {
        const d = (t + a) / 2;
        s & l ? t = d : a = d;
      }
      o = !o;
    }
  }
  return {
    south: t,
    north: a,
    west: i,
    east: r
  };
}

function ke(e, t) {
  if (!C(e)) throw new RangeError("Invalid GeoHash");
  if (Xe(t), t > e.length) throw new RangeError("A GeoHash cannot be made more precise");
  return e.slice(0, t);
}

function xa(e, t, a, i) {
  if (!Number.isFinite(a) || a < 0) throw new RangeError("Invalid position accuracy");
  const r = Mt(e, t, i),
    o = Math.min(Math.PI, a / Vt),
    n = o / V,
    l = o > 0 && Math.abs(e) + n >= 90 ? 180 : Math.asin(Math.min(1, Math.sin(o) / Math.cos(e * V))) / V,
    d = Math.max(-90, e - n),
    c = Math.min(90, e + n),
    p = t - l,
    u = t + l;
  let g = "";
  for (let m = i; m >= 1; m--) {
    const h = ke(r, m),
      y = Qe(h);
    if (d >= y.south && c <= y.north && p >= y.west && u <= y.east) return {
      geohash: h,
      coverage: "within-reported-accuracy"
    };
    !g && c - d <= y.north - y.south && u - p <= y.east - y.west && (g = h);
  }
  return {
    geohash: g || ke(r, 1),
    coverage: "spans-cells"
  };
}

function ja(e) {
  const {
    south: t,
    north: a,
    west: i,
    east: r
  } = Qe(e);
  return {
    width: (r - i) * 111.32 * Math.cos((t + a) / 2 * V),
    height: (a - t) * 111.32
  };
}

const et = (2 << 20) - 4096,
  D = new TextEncoder(),
  Kt = new TextDecoder("utf-8", {
    fatal: !0
  }),
  tt = "oz-live-1",
  Aa = 1,
  Ce = 45e3,
  // Participant receive ceiling is independent of the 90 s publication lease.
  PARTICIPANT_ACCEPTED_LEASE_MS = 180e3,
  Ea = 15e3,
  za = 480 * 6e4,
  Bt = 5e3,
  Gt = [["looking-for", "seek-help", "answers"], ["offering", "offer-help", "expertise"], ["expressing", "opinions", "experiences"], ["exploring", "learning", "debating"], ["connecting", "companionship", "networking"], ["creating", "collaborating", "organizing"], ["enjoying", "disliking"], ["hot", "not"], ["for", "against"]],
  Pe = Gt.flat(),
  me = e => Array.from(e instanceof Uint8Array ? e : new Uint8Array(e), t => t.toString(16).padStart(2, "0")).join(""),
  ie = e => Uint8Array.from(e.match(/../g) ?? [], t => Number.parseInt(t, 16)),
  G = async e => me(await crypto.subtle.digest("SHA-256", e));

function he(e) {
  return e.normalize("NFKC").toLowerCase().normalize("NFKC").replace(new RegExp("\\p{White_Space}+", "gu"), " ").trim();
}

const x = (e, t) => typeof e == "string" && e.trim().length > 0 && D.encode(e).length <= t && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(e),
  at = e => /^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/.test(e);

function Ht(e, t) {
  return x(t, 192) && (e === "semantic" ? at(t) : e === "text" && he(t) === t);
}

async function Ut(e, t, a = t) {
  const i = e === "text" ? he(t) : t;
  if (!Ht(e, i)) throw Error("Enter a valid topic.");
  return {
    source: e,
    key: i,
    label: x(a, 192) ? a.trim() : i,
    hash: (await G(D.encode(i))).slice(0, 16)
  };
}

const $t = (e, t) => [3, 4, 5, 6].filter(a => a <= e.length).map(a => "/oz/geohash/" + e.slice(0, a) + (t ? "/" + t : ""));

async function Oa() {
  const e = await crypto.subtle.generateKey({
      name: "ECDSA",
      namedCurve: "P-256"
    }, !1, ["sign", "verify"]),
    t = new Uint8Array(await crypto.subtle.exportKey("raw", e.publicKey));
  return {
    privateKey: e.privateKey,
    publicKey: me(t),
    token: await G(t)
  };
}

function it(e, t = !1) {
  return ["VIRTUAL", "IRL", "BOTH", "NONE"].includes(e.mode) && Array.isArray(e.roles) && e.roles.length <= Pe.length && new Set(e.roles).size === e.roles.length && e.roles.every(a => Pe.includes(a)) && Array.isArray(e.relevants) && D.encode(JSON.stringify(e.relevants)).length <= et - 8192 && new Set(e.relevants).size === e.relevants.length && e.relevants.every(a => x(a, 208)) && (e.expression === void 0 || Je(e.expression)) && (!t || Dt(e.expression));
}

const de = ["v", "kind", "action", "source", "key", "hash", "prefix", "token", "publicKey", "revision", "sequence", "at", "until", "mode", "roles", "relevants", "title"],
  nt = e => D.encode(JSON.stringify([...de.map(t => e[t]), ...(Object.hasOwn(e, "expression") ? [e.expression] : []), ...(Object.hasOwn(e, "cell") ? [e.cell, e.description] : []), ...(Object.hasOwn(e, "intro") ? [e.intro] : [])]));

function addressMaterial052(e) {
  const a=e?.intro;
  return !Object.hasOwn(e,'intro') || !!a && Object.keys(a).length===4 && a.v==='oz-address-1' &&
    /^04[a-f0-9]{128}$/.test(a.box) && typeof a.group==='string' && typeof a.groupSig==='string' &&
    (a.group ? /^04[a-f0-9]{128}$/.test(a.group)&&/^[a-f0-9]{128}$/.test(a.groupSig)&&!!e.expression?.name : a.groupSig==='') &&
    ['participant','spot-enrol'].includes(e.kind) && e.action==='upsert';
}

async function qa(e, t) {
  return {
    ...e,
    sig: me(await crypto.subtle.sign({
      name: "ECDSA",
      hash: "SHA-256"
    }, t, nt(e)))
  };
}

function Jt(e, t, a) {
  return {
    source: e.source,
    key: e.key,
    hash: e.hash,
    token: a.token,
    publicKey: a.publicKey,
    mode: t.mode,
    roles: t.roles,
    relevants: t.relevants,
    ...(t.expression ? {
      expression: t.expression
    } : {})
  };
}

function La(e, t, a, i, r, o, n, s, l) {
  return {
    v: tt,
    kind: "participant",
    action: l,
    ...Jt(e, l === "withdraw" ? {
      mode: "VIRTUAL",
      roles: [],
      relevants: []
    } : t, a),
    prefix: i,
    revision: r,
    sequence: o,
    at: n,
    until: s,
    title: ""
  };
}

// Routing hashes and public-key tokens are stable across signed renewals.
const participantTopicHashes052=new Map(), participantTokens052=new Map();
function cachedRoutingHash052(cache,key,bytes){
  let result=cache.get(key);
  if(!result){
    result=G(bytes(key));
    if(cache.size>=2048)cache.delete(cache.keys().next().value);
    cache.set(key,result);
    result.catch(()=>{if(cache.get(key)===result)cache.delete(key);});
  }
  return result;
}

async function ka(e, t, a, i = Date.now()) {
  if (a || e.byteLength > et) return;
  const r = /^oz:spot:[a-f0-9]{32}$/.test(t),
    o = parseRoute(t);
  if (!(!o && !r)) try {
    const n = JSON.parse(Kt.decode(e));
    if (!n || typeof n != "object" || Object.keys(n).length !== de.length + 1 + (Object.hasOwn(n, "expression") ? 1 : 0) + (Object.hasOwn(n, "cell") ? 2 : 0) + (Object.hasOwn(n,'intro') ? 1 : 0) || !addressMaterial052(n) || Object.hasOwn(n, "cell") && (n.kind !== "spot" && n.kind !== "spot-enrol" || !C(n.cell) || !n.cell.startsWith(n.prefix) || !(n.description === "" || x(n.description, 512))) || !de.every(l => Object.hasOwn(n, l)) || Object.hasOwn(n, "expression") && (n.kind !== "participant" && n.kind !== "spot-enrol" || n.action !== "upsert") || !Object.hasOwn(n, "sig") || n.v !== tt || !["upsert", "withdraw"].includes(n.action) || (r ? n.kind !== "spot-enrol" || n.key !== t || n.prefix !== n.cell : n.prefix !== o.prefix) || (r && !C(n.prefix)) || !x(n.key, 192) || !/^[a-f0-9]{16}$/.test(n.hash) || !/^[a-f0-9]{64}$/.test(n.token) || !/^04[a-f0-9]{128}$/.test(n.publicKey) || !/^[a-f0-9]{128}$/.test(n.sig) || (n.source === "text" ? he(n.key) !== n.key : n.source !== "semantic" || !at(n.key)) || ![n.sequence, n.revision, n.at, n.until].every(Number.isSafeInteger) || n.sequence < 1 || n.revision < 1 || n.at > i + Bt || n.until <= i || n.until <= n.at || (r ? n.until !== Number.MAX_SAFE_INTEGER || i - n.at > Ce : n.until - n.at > (n.kind === "participant" ? PARTICIPANT_ACCEPTED_LEASE_MS : Ce)) || !it(n)) return;
    if (n.kind === "participant") {
      if (o?.topicHash !== n.hash || n.expression?.badges && (n.source !== "semantic" || n.expression.badges[0].topic !== n.key) || n.title !== "" || n.action === "withdraw" && (n.roles.length || n.relevants.length || n.mode !== "VIRTUAL")) return;
    } else if (n.kind === "spot" || n.kind === "spot-enrol") {
      if (o?.topicHash || n.source !== "semantic" || !r && n.key !== "oz:spot:" + n.token.slice(0, 32)) return;
      if (n.kind === "spot") {
        if (!x(n.title, 160) || n.roles.length || n.relevants.length) return;
      } else if (!n.cell || n.title !== "" || n.description !== "" || n.expression?.badges || n.action === "withdraw" && (n.roles.length || n.relevants.length || n.mode !== "VIRTUAL")) return;
    } else return;
    const topicHash=await cachedRoutingHash052(participantTopicHashes052,n.key,key=>D.encode(key));
    if(topicHash.slice(0,16)!==n.hash || await cachedRoutingHash052(participantTokens052,n.publicKey,ie)!==n.token)return;
    if (!await ue(n.publicKey,n.sig,nt(n))) return;
    const address = n.intro;
    if (address?.group && !await ue(address.group, address.groupSig, D.encode(JSON.stringify(
      ["oz-address-1", n.publicKey, address.box, n.key, n.revision, address.group]
    )))) return;
    return n;
  } catch {
    return;
  }
}


const ye = e => /^oz:spot:[0-9a-f]{32}$/.test(e),
  Ra = e => {
    if (!ye(e)) throw Error("Invalid Spot identity.");
    return e;
  },
  Zt = 24e4,
  _e = new TextEncoder(),
  P = e => Array.from(new Uint8Array(e), t => t.toString(16).padStart(2, "0")).join(""),
  R = e => Uint8Array.from(e.match(/../g) ?? [], t => parseInt(t, 16)),
  ve = {
    name: "ECDSA",
    hash: "SHA-256"
  },
  O = new Map();


async function ue(e, t, a) {
  if (!/^04[a-f0-9]{128}$/.test(e) || !/^[a-f0-9]{128}$/.test(t)) return !1;
  let i = O.get(e);
  return i || (i = await crypto.subtle.importKey("raw", R(e), {
    name: "ECDSA",
    namedCurve: "P-256"
  }, !1, ["verify"]), O.size >= 1024 && O.delete(O.keys().next().value), O.set(e, i)), crypto.subtle.verify(ve, i, R(t), a);
}


export { Oa as createBrowserIdentity, Ut as topic, $t as topicPaths, La as unsignedParticipation, qa as signParticipation, ka as decodeParticipation, it as validDisclosure, Je as validExpression, He as validTraits, Dt as validAuthoredExpression, Pe as ROLES, Mt as encodeGeohash, Qe as geohashBounds, ue as verifySignature, nt as participationBytes };
