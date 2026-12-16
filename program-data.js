(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SBD_PROGRAM = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  const START_DATE_ISO = '2026-12-21';
  const INITIAL_E1RM = { S: 150, B: 117, SD: 178, CD: 135 };
  const STEP = 2.5;
  const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

  function parseIsoDateUTC(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function addDaysUTC(date, days) {
    const d = new Date(date.getTime());
    d.setUTCDate(d.getUTCDate() + days);
    return d;
  }

  function formatDateRu(date) {
    const d = String(date.getUTCDate()).padStart(2, '0');
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const y = date.getUTCFullYear();
    return `${d}.${m}.${y}`;
  }

  function formatDateIso(date) {
    const d = String(date.getUTCDate()).padStart(2, '0');
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const y = date.getUTCFullYear();
    return `${y}-${m}-${d}`;
  }

  function roundWeight(val, step = STEP) {
    const s = Number(step) > 0 ? Number(step) : STEP;
    return Math.round(val / s + 1e-9) * s;
  }

  const EX = {
    S: {
      name: 'Присед low-bar (соревн.)',
      code: 'S',
      group: 'S',
      base: 'S',
      rest: '3–4 мин',
      restSec: 210,
      cue: 'Распор коленями в яме, грудь в гриф, выход бёдрами и грудью одновременно; запястье в линию'
    },
    PS: {
      name: 'Присед с паузой 2 с внизу',
      code: 'PS',
      group: 'S',
      base: 'S',
      rest: '2–3 мин',
      restSec: 150,
      cue: 'Пауза 2 с в самом низу без расслабления спины, мощный срыв вверх'
    },
    BP: {
      name: 'Жим лёжа с паузой (соревн.)',
      code: 'BP',
      group: 'B',
      base: 'B',
      rest: '3–4 мин',
      restSec: 210,
      cue: 'Чёткая пауза 1 с на груди, ноги в пол, гнуть гриф, взрывной срыв и дожим'
    },
    BT: {
      name: 'Жим лёжа в касание',
      code: 'BT',
      group: 'B',
      base: 'B',
      rest: '2–3 мин',
      restSec: 150,
      cue: 'Касание без отбива, контроль опускания, ноги в пол, гнуть гриф'
    },
    CGB: {
      name: 'Жим узким хватом',
      code: 'CGB',
      group: 'B',
      base: 'B',
      rest: '2–3 мин',
      restSec: 150,
      cue: 'Хват на ширине плеч (на 2–3 пальца уже соревн.), локти вдоль корпуса, касание без отбива — акцент на трицепс и середину жима'
    },
    SD: {
      name: 'Тяга сумо (соревн.)',
      code: 'SD',
      group: 'D',
      base: 'SD',
      rest: '3–4 мин',
      restSec: 210,
      cue: 'Выжать слабину грифа, раздвинуть пол ногами, бёдра близко к грифу, носки ~45°'
    },
    CD: {
      name: 'Тяга классикой',
      code: 'CD',
      group: 'D',
      base: 'CD',
      rest: '2–3 мин',
      restSec: 150,
      cue: 'Гриф над серединой стопы, спина нейтральна, отталкивать пол ногами; RPE ≤7, пояс'
    }
  };

  function makeMain(key, sets, reps, pct, rpe, opts = {}) {
    const e = EX[key];
    return {
      name: opts.name || e.name,
      code: e.code,
      group: e.group,
      base: e.base,
      sets,
      reps,
      pct,
      rpe: Number(rpe),
      rest: opts.rest || e.rest,
      restSec: opts.restSec || e.restSec,
      cue: opts.cue || e.cue,
      isBackoff: Boolean(opts.isBackoff),
      isTech: Boolean(opts.isTech)
    };
  }

  function makeAcc(name, sets, reps, rpe, rest, restSec, cue) {
    return {
      name,
      code: 'ACC',
      group: 'Подсобка',
      base: null,
      sets,
      reps,
      pct: null,
      rpe: Number(rpe),
      rest,
      restSec,
      cue,
      isBackoff: false,
      isTech: false
    };
  }

  const ACC_DEF = {
    PULL_W: { name: 'Подтягивания с весом', reps: 6, rpe: 8, kind: 'big', cue: 'Полная амплитуда, без рывков; суперсет в паре' },
    PULL_BW: { name: 'Подтягивания (свой вес)', reps: 10, rpe: 7, kind: 'big', cue: 'Чёткий контроль опускания, без читинга' },
    CHEST_ROW: { name: 'Тяга с упором в грудь', reps: 10, rpe: 8, kind: 'big', cue: 'Сводить лопатки без осевой нагрузки на поясницу' },
    LEG_PRESS: { name: 'Жим ногами', reps: 10, rpe: 7, kind: 'big', cue: 'Полная глубина без отрыва таза, колени по носкам (RPE 7)' },
    LEG_CURL: { name: 'Сгибания голени в тренажёре', reps: 12, rpe: 8, kind: 'big', cue: 'Контроль разгибания 2 с, таз прижат — баланс и защита коленей' },
    LAT_RAISE: { name: 'Махи гантелями в стороны', reps: 16, rpe: 8, kind: 'iso', cue: 'Умеренный вес, акцент на среднюю дельту' },
    FACE_PULL: { name: 'Тяга каната к лицу', reps: 16, rpe: 7, kind: 'iso', cue: 'Тянуть к переносице, разворачивая плечи наружу' },
    CURLS: { name: 'Сгибания рук с гантелями', reps: 12, rpe: 8, kind: 'iso', cue: 'Локти зафиксированы, без раскачки корпуса' },
    TRICEPS: { name: 'Разгибания на трицепс с канатом', reps: 12, rpe: 8, kind: 'iso', cue: 'Разводить канат в нижней точке, локти прижаты' },
    LEG_RAISE: { name: 'Подъём ног в висе', reps: 12, rpe: 8, kind: 'iso', cue: 'Подкручивать таз вверх, без раскачки' }
  };

  function acc(key, bigSets, isoSets = 2) {
    const d = ACC_DEF[key];
    const sets = d.kind === 'big' ? bigSets : isoSets;
    const rest = d.kind === 'big' ? '90 с (суперсет)' : '60 с (суперсет)';
    const restSec = d.kind === 'big' ? 90 : 60;
    return makeAcc(d.name, sets, d.reps, d.rpe, rest, restSec, d.cue);
  }

  function acc4Days(dayNum, bigSets) {
    if (dayNum === 1) {
      return [
        acc('PULL_W', bigSets), acc('LAT_RAISE', bigSets),
        acc('LEG_PRESS', bigSets), acc('LEG_RAISE', bigSets)
      ];
    }
    if (dayNum === 2) {
      return [
        acc('CHEST_ROW', bigSets), acc('TRICEPS', bigSets),
        acc('LEG_CURL', bigSets), acc('FACE_PULL', bigSets),
        acc('CURLS', bigSets)
      ];
    }
    if (dayNum === 3) {
      return [
        acc('PULL_BW', bigSets), acc('LAT_RAISE', bigSets),
        acc('LEG_PRESS', bigSets), acc('TRICEPS', bigSets)
      ];
    }
    return [
      acc('CHEST_ROW', bigSets), acc('FACE_PULL', bigSets),
      acc('CURLS', bigSets), acc('LEG_RAISE', bigSets)
    ];
  }

  function acc3Days(dayNum, bigSets) {
    if (dayNum === 1) {
      return [
        acc('PULL_W', bigSets), acc('LAT_RAISE', bigSets),
        acc('LEG_PRESS', bigSets), acc('LEG_RAISE', bigSets),
        acc('CURLS', bigSets), acc('FACE_PULL', bigSets)
      ];
    }
    if (dayNum === 2) {
      return [
        acc('CHEST_ROW', bigSets), acc('TRICEPS', bigSets),
        acc('LEG_RAISE', bigSets), acc('LAT_RAISE', bigSets),
        acc('CURLS', bigSets)
      ];
    }
    return [
      acc('PULL_BW', bigSets), acc('TRICEPS', bigSets),
      acc('CHEST_ROW', bigSets), acc('FACE_PULL', bigSets),
      acc('LEG_PRESS', bigSets), acc('LEG_CURL', bigSets)
    ];
  }

  function estimateDayMinutes(day, weekNum) {
    const mainRows = day.rows.filter((r) => r.pct !== null);
    const accRows = day.rows.filter((r) => r.pct === null);
    let mins = mainRows.length === 1 ? 8 : 10;

    if (weekNum === 8 && day.dayNum === 3) {
      mins += mainRows.length * 14;
    } else {
      let hasLowerBody = false;
      for (const r of mainRows) {
        if (r.isBackoff) {
          mins += r.sets * 3.2;
        } else if ((r.group === 'S' || r.group === 'D') && hasLowerBody) {
          mins += 4 + r.sets * 3;
        } else {
          if (r.group === 'S' || r.group === 'D') {
            hasLowerBody = true;
          }
          const isComp = (r.code === 'S' || r.code === 'BP' || r.code === 'SD') && !r.isTech;
          mins += isComp ? (8 + r.sets * 3.5) : (6 + r.sets * 2.8);
        }
      }
    }

    const accSetsTotal = accRows.reduce((sum, r) => sum + r.sets, 0);
    mins += accSetsTotal * 1.6;
    return Math.round(mins / 5) * 5;
  }

  const weeks = [
    {
      weekNum: 1,
      block: 1,
      freq: '2 / 4 / 2',
      title: 'Неделя 1 — Блок 1: Вход и наработка объёма',
      focus: 'Разнос приседа Пн и сумо Чт на 72 ч, разгрузочный Вт (CGB + сгибания голени), оценка e1RM приседа',
      offsets: [0, 1, 3, 5],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 5, 0.725, 7, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 3, 5, 0.675, 6.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 4, 6, 0.70, 6.5),
            ...acc4Days(1, 2)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('CGB', 3, 8, 0.625, 6.5),
            ...acc4Days(2, 2)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('SD', 1, 4, 0.75, 7, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 2, 4, 0.70, 6.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 1, 3, 0.80, 7, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 3, 4, 0.725, 7, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc4Days(3, 2)
          ]
        },
        {
          dayNum: 4,
          rows: [
            makeMain('PS', 3, 4, 0.625, 6),
            makeMain('CD', 3, 4, 0.65, 6),
            makeMain('BT', 3, 6, 0.675, 6),
            ...acc4Days(4, 2)
          ]
        }
      ]
    },
    {
      weekNum: 2,
      block: 1,
      freq: '2 / 3 / 1',
      title: 'Неделя 2 — Блок 1: Базовый объём (НГ-неделя, Пт 01.01 перенос)',
      focus: 'Плавный рост тоннажа на 3 тренировках; пятничную тренировку 01.01.2027 перенести на Сб/Вс',
      offsets: [0, 2, 4],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 5, 0.75, 7.5, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 4, 5, 0.70, 7, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 4, 5, 0.725, 7),
            ...acc3Days(1, 3)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('SD', 1, 4, 0.775, 7.5, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 3, 4, 0.725, 7, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('CGB', 3, 6, 0.675, 7),
            ...acc3Days(2, 3)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('PS', 4, 4, 0.65, 7),
            makeMain('BP', 1, 3, 0.825, 7.5, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 3, 4, 0.75, 7, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc3Days(3, 3)
          ]
        }
      ]
    },
    {
      weekNum: 3,
      block: 1,
      freq: '3 / 3 / 1',
      title: 'Неделя 3 — Блок 1: Силовая нагрузка (присед 3×/нед)',
      focus: 'Частота приседа 3×/нед (лёгкая техника в Ср перед тягой), первый замер e1RM для Блока 2',
      offsets: [0, 2, 4],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 5, 0.775, 8, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 4, 5, 0.725, 7.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 5, 4, 0.75, 7.5),
            ...acc3Days(1, 3)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('S', 2, 3, 0.65, 6, { name: 'Присед low-bar (техника, перед сумо)', rest: '2–3 мин', restSec: 150, isTech: true }),
            makeMain('SD', 1, 3, 0.825, 8, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 3, 4, 0.75, 7.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('CGB', 4, 6, 0.70, 7.5),
            ...acc3Days(2, 3)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('PS', 4, 4, 0.675, 7.5),
            makeMain('BP', 1, 2, 0.875, 8, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 4, 3, 0.80, 7.5, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc3Days(3, 3)
          ]
        }
      ]
    },
    {
      weekNum: 4,
      block: 1,
      freq: '3 / 4 / 2',
      title: 'Неделя 4 — Блок 1: Пик объёма (4 дня)',
      focus: 'Максимальный объём блока: тяжёлый присед Пн, разгрузочный Вт (CGB), сумо Чт, контроль по светофору боли',
      offsets: [0, 1, 3, 5],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 6, 0.75, 8, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 3, 6, 0.70, 7.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 4, 5, 0.75, 7.5),
            ...acc4Days(1, 3)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('CGB', 4, 6, 0.70, 7.5),
            ...acc4Days(2, 3)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('S', 2, 3, 0.675, 6, { name: 'Присед low-bar (техника, перед сумо)', rest: '2–3 мин', restSec: 150, isTech: true }),
            makeMain('SD', 1, 3, 0.825, 8, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 4, 3, 0.775, 7.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 1, 1, 0.875, 7.5, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 4, 3, 0.80, 8, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc4Days(3, 3)
          ]
        },
        {
          dayNum: 4,
          rows: [
            makeMain('PS', 4, 4, 0.675, 7.5),
            makeMain('CD', 3, 4, 0.725, 7),
            makeMain('BT', 3, 8, 0.675, 7),
            ...acc4Days(4, 3)
          ]
        }
      ]
    },
    {
      weekNum: 5,
      block: 2,
      freq: '2 / 3 / 1',
      title: 'Неделя 5 — Блок 2: Переход и разгрузка объёма (−35%)',
      focus: 'Сброс накопленной усталости после пика объёма, старт работы от обновлённого e1RM Блока 2',
      offsets: [0, 2, 4],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 3, 0.825, 7, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 3, 3, 0.775, 6.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 3, 4, 0.80, 7),
            ...acc3Days(1, 2)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('SD', 1, 3, 0.825, 7, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 2, 3, 0.775, 6.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('CGB', 3, 6, 0.70, 7),
            ...acc3Days(2, 2)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('PS', 3, 3, 0.70, 7),
            makeMain('BP', 1, 2, 0.875, 8, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 3, 3, 0.825, 7.5, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc3Days(3, 2)
          ]
        }
      ]
    },
    {
      weekNum: 6,
      block: 2,
      freq: '3 / 4 / 2',
      title: 'Неделя 6 — Блок 2: Интенсификация (4 дня)',
      focus: 'Тяжёлые двойки и сингл 90% в жиме, разнос приседа (Пн) и сумо (Чт) на 72 ч, Вт без осевой',
      offsets: [0, 1, 3, 5],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 2, 0.875, 8, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 4, 3, 0.80, 7.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 4, 3, 0.825, 7.5),
            ...acc4Days(1, 3)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('CGB', 3, 4, 0.75, 7.5),
            ...acc4Days(2, 3)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('S', 2, 2, 0.725, 6, { name: 'Присед low-bar (техника, перед сумо)', rest: '2–3 мин', restSec: 150, isTech: true }),
            makeMain('SD', 1, 2, 0.875, 8, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 3, 2, 0.825, 7.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 1, 1, 0.90, 8, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 3, 2, 0.85, 7.5, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc4Days(3, 3)
          ]
        },
        {
          dayNum: 4,
          rows: [
            makeMain('PS', 4, 3, 0.725, 7.5),
            makeMain('CD', 3, 3, 0.75, 7),
            makeMain('BT', 3, 4, 0.775, 7),
            ...acc4Days(4, 3)
          ]
        }
      ]
    },
    {
      weekNum: 7,
      block: 2,
      freq: '2 / 3 / 1',
      title: 'Неделя 7 — Блок 2: Тяжёлые веса, малый объём',
      focus: 'Синглы 90–92.5% @ RPE 8 на топ-сетах, сокращённая подсобка для свежести ЦНС',
      offsets: [0, 2, 4],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 1, 1, 0.90, 8, { name: 'Присед low-bar (топ-сет)' }),
            makeMain('S', 3, 2, 0.85, 7.5, { name: 'Присед low-bar (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('BP', 3, 3, 0.85, 8),
            ...acc3Days(1, 2)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('SD', 1, 1, 0.90, 8, { name: 'Тяга сумо (топ-сет)' }),
            makeMain('SD', 2, 2, 0.85, 7.5, { name: 'Тяга сумо (бэк-офф от топ-сета)', isBackoff: true }),
            makeMain('CGB', 3, 4, 0.75, 7.5),
            ...acc3Days(2, 2)
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('PS', 3, 2, 0.75, 7),
            makeMain('BP', 1, 1, 0.925, 8, { name: 'Жим лёжа с паузой (топ-сет)' }),
            makeMain('BP', 3, 2, 0.85, 7.5, { name: 'Жим лёжа с паузой (бэк-офф от топ-сета)', isBackoff: true }),
            ...acc3Days(3, 2)
          ]
        }
      ]
    },
    {
      weekNum: 8,
      block: 2,
      freq: '3 / 3 / 2',
      title: 'Неделя 8 — Блок 2: Подводка и ТЕСТ синглов @ RPE 8',
      focus: 'Сброс усталости в Пн и Ср (правило «2 раза/нед» на подсобку здесь не действует), в Сб тест синглов @ RPE 8',
      offsets: [0, 2, 5],
      days: [
        {
          dayNum: 1,
          rows: [
            makeMain('S', 3, 2, 0.80, 6.5),
            makeMain('BP', 3, 2, 0.80, 6.5),
            makeMain('SD', 2, 2, 0.70, 6),
            makeAcc('Подтягивания', 2, 6, 7, '90 с (суперсет)', 90, 'Лёгкий тонус без закисления'),
            acc('LEG_RAISE', 2)
          ]
        },
        {
          dayNum: 2,
          rows: [
            makeMain('BT', 3, 3, 0.70, 6),
            makeMain('S', 2, 3, 0.65, 5.5, { name: 'Присед low-bar (техника, легко)', rest: '2–3 мин', restSec: 150, isTech: true }),
            makeAcc('Тяга с упором в грудь', 2, 10, 7, '90 с (суперсет)', 90, 'Лёгкий пампинг верха'),
            makeAcc('Махи гантелями в стороны', 2, 16, 7, '60 с (суперсет)', 60, 'Без отказа')
          ]
        },
        {
          dayNum: 3,
          rows: [
            makeMain('S', 1, 1, 0.922, 8, { name: 'ТЕСТ: Присед low-bar (сингл @ RPE 8)', cue: 'Лестница: 40%×5, 60%×3, 75%×1, 85%×1, затем сингл @ RPE 8' }),
            makeMain('BP', 1, 1, 0.922, 8, { name: 'ТЕСТ: Жим лёжа с паузой (сингл @ RPE 8)', cue: 'Лестница: 40%×5, 60%×3, 75%×1, 85%×1, затем сингл @ RPE 8' }),
            makeMain('SD', 1, 1, 0.922, 8, { name: 'ТЕСТ: Тяга сумо (сингл @ RPE 8)', cue: 'Лестница: 40%×5, 60%×3, 75%×1, 85%×1, затем сингл @ RPE 8' })
          ]
        }
      ]
    }
  ];

  const RPE_ROWS = [
    { rpe: 10, vals: [1.000, 0.955, 0.922, 0.892, 0.863, 0.837, 0.811, 0.786, 0.762, 0.739] },
    { rpe: 9.5, vals: [0.978, 0.939, 0.907, 0.878, 0.850, 0.824, 0.799, 0.774, 0.751, 0.723] },
    { rpe: 9, vals: [0.955, 0.922, 0.892, 0.863, 0.837, 0.811, 0.786, 0.762, 0.739, 0.707] },
    { rpe: 8.5, vals: [0.939, 0.907, 0.878, 0.850, 0.824, 0.799, 0.774, 0.751, 0.723, 0.694] },
    { rpe: 8, vals: [0.922, 0.892, 0.863, 0.837, 0.811, 0.786, 0.762, 0.739, 0.707, 0.680] },
    { rpe: 7.5, vals: [0.907, 0.878, 0.850, 0.824, 0.799, 0.774, 0.751, 0.723, 0.694, 0.667] },
    { rpe: 7, vals: [0.892, 0.863, 0.837, 0.811, 0.786, 0.762, 0.739, 0.707, 0.680, 0.653] },
    { rpe: 6.5, vals: [0.878, 0.850, 0.824, 0.799, 0.774, 0.751, 0.723, 0.694, 0.667, 0.640] },
    { rpe: 6, vals: [0.863, 0.837, 0.811, 0.786, 0.762, 0.739, 0.707, 0.680, 0.653, 0.626] }
  ];

  function createDefaultState() {
    return {
      version: 1,
      updatedAt: 0,
      settings: {
        startDate: START_DATE_ISO,
        b1: { ...INITIAL_E1RM },
        manualB2: { S: null, B: null, SD: null, CD: null },
        step: STEP,
        barWeight: 20,
        maxPlate: 20,
        updatedAt: 0
      },
      days: {},
      sets: {},
      measurements: {
        start: {
          date: '2026-12-17',
          bw: 72.5,
          waist: null,
          chest: 90.0,
          biceps: null,
          thigh: 56.0,
          photo: '',
          comment: 'Старт (грудь в покое 90 / на вдохе 98)',
          updatedAt: 0
        }
      }
    };
  }

  function calcE1RM(weight, reps, rpe) {
    const w = Number(weight);
    const k = Number(reps);
    const r = Number(rpe);
    if (!(w > 0) || !(k >= 1 && k <= 10) || !(r >= 6 && r <= 10)) return null;
    const row = RPE_ROWS.find((item) => item.rpe === r);
    if (!row) return null;
    const pct = row.vals[k - 1];
    if (!pct) return null;
    return Math.round((w / pct) * 10) / 10;
  }

  function getWeekBestE1RM(state, weekNum) {
    const wObj = weeks.find((w) => w.weekNum === weekNum);
    const best = { S: 0, BP: 0, SD: 0, CD: 0 };
    if (!wObj || !state || !state.sets) return best;
    wObj.days.forEach((d) => {
      d.rows.forEach((ex, exIdx) => {
        if (ex.code !== 'S' && ex.code !== 'BP' && ex.code !== 'SD' && ex.code !== 'CD') return;
        const s = state.sets[`w${weekNum}d${d.dayNum}e${exIdx}`];
        if (!s) return;
        const e1 = calcE1RM(s.weight, s.reps, s.rpe);
        if (e1 && e1 > best[ex.code]) best[ex.code] = e1;
      });
    });
    return best;
  }

  function getEffectiveE1RM(state) {
    const st = state && state.settings ? state.settings : createDefaultState().settings;
    const step = Number(st.step) > 0 ? Number(st.step) : STEP;
    const b1 = {
      S: Number(st.b1 && st.b1.S) || INITIAL_E1RM.S,
      B: Number(st.b1 && st.b1.B) || INITIAL_E1RM.B,
      SD: Number(st.b1 && st.b1.SD) || INITIAL_E1RM.SD,
      CD: Number(st.b1 && st.b1.CD) || INITIAL_E1RM.CD
    };
    const m2 = st.manualB2 || {};
    const w3 = getWeekBestE1RM(state, 3);
    const w4 = getWeekBestE1RM(state, 4);

    const b2 = {
      S: Number(m2.S) > 0 ? Number(m2.S) : roundWeight(Math.min(b1.S * 1.06, Math.max(b1.S, w3.S, w4.S)), step),
      B: Number(m2.B) > 0 ? Number(m2.B) : roundWeight(Math.min(b1.B * 1.06, Math.max(b1.B, w3.BP, w4.BP)), step),
      SD: Number(m2.SD) > 0 ? Number(m2.SD) : roundWeight(Math.min(b1.SD * 1.06, Math.max(b1.SD, w3.SD, w4.SD)), step),
      CD: 0
    };
    b2.CD = Number(m2.CD) > 0
      ? Number(m2.CD)
      : roundWeight(Math.min(b1.CD * 1.06, Math.max(b1.CD, b1.CD * (b2.SD / b1.SD), w3.CD, w4.CD)), step);

    const testTarget = {
      S: roundWeight(b2.S * 0.922, step),
      B: roundWeight(b2.B * 0.922, step),
      SD: roundWeight(b2.SD * 0.922, step)
    };
    return { b1, b2, testTarget, step };
  }

  function getPlannedWeight(state, weekNum, dayNum, exIdx) {
    const wObj = weeks.find((w) => w.weekNum === weekNum);
    if (!wObj) return null;
    const dObj = wObj.days.find((d) => d.dayNum === dayNum);
    if (!dObj) return null;
    const ex = dObj.rows[exIdx];
    if (!ex || ex.pct === null) return null;

    const eff = getEffectiveE1RM(state);
    const step = eff.step;
    const refMap = wObj.block === 1 ? eff.b1 : eff.b2;

    if (ex.isBackoff && exIdx > 0) {
      const topEx = dObj.rows[exIdx - 1];
      const topSet = state && state.sets ? state.sets[`w${weekNum}d${dayNum}e${exIdx - 1}`] : null;
      if (topSet && Number(topSet.weight) > 0 && topEx && topEx.pct > 0) {
        const topW = Number(topSet.weight);
        const topRpe = Number(topSet.rpe);
        const rpeFactor = topRpe > 0 ? Math.max(0.85, Math.min(1.08, 1 - 0.04 * (topRpe - topEx.rpe))) : 1;
        return roundWeight(topW * (ex.pct / topEx.pct) * rpeFactor, step);
      }
    }
    return roundWeight(refMap[ex.base] * ex.pct, step);
  }

  function calcPlates(totalWeight, barWeight = 20, maxPlate = 20) {
    const bar = Number(barWeight) > 0 ? Number(barWeight) : 20;
    const maxP = Number(maxPlate) >= 25 ? 25 : 20;
    const perSide = Math.max(0, (Number(totalWeight) - bar) / 2);
    const sizes = maxP >= 25 ? [25, 20, 15, 10, 5, 2.5, 1.25] : [20, 15, 10, 5, 2.5, 1.25];
    let rem = Math.round(perSide * 100) / 100;
    const plates = [];
    for (const size of sizes) {
      const count = Math.floor((rem + 0.001) / size);
      if (count > 0) {
        plates.push({ size, count });
        rem = Math.round((rem - count * size) * 100) / 100;
      }
    }
    return { perSide, plates, remainder: rem };
  }

  function getWarmupPlan(workWeight, barWeight = 20, maxPlate = 20, step = STEP) {
    const w = Number(workWeight) || 0;
    const bar = Number(barWeight) > 0 ? Number(barWeight) : 20;
    const defs = [
      { label: 'Пустой гриф', pct: null, reps: 10 },
      { label: 'Разминка 2', pct: 0.45, reps: 5 },
      { label: 'Разминка 3', pct: 0.62, reps: 3 },
      { label: 'Разминка 4', pct: 0.78, reps: 2 },
      { label: 'Разминка 5 (перед тяж. ≥85%)', pct: 0.90, reps: 1 },
      { label: 'Рабочий вес', pct: 1.0, reps: 'план' }
    ];
    return defs.map((d) => {
      const weight = d.pct === null ? bar : (d.pct === 1 ? w : Math.max(bar, roundWeight(w * d.pct, step)));
      const plateInfo = calcPlates(weight, bar, maxPlate);
      return {
        ...d,
        weight,
        perSide: plateInfo.perSide,
        plates: plateInfo.plates
      };
    });
  }

  return {
    START_DATE_ISO,
    INITIAL_E1RM,
    STEP,
    DAY_NAMES,
    EX,
    ACC_DEF,
    weeks,
    RPE_ROWS,
    parseIsoDateUTC,
    addDaysUTC,
    formatDateRu,
    formatDateIso,
    roundWeight,
    estimateDayMinutes,
    createDefaultState,
    calcE1RM,
    getWeekBestE1RM,
    getEffectiveE1RM,
    getPlannedWeight,
    calcPlates,
    getWarmupPlan
  };
}));
