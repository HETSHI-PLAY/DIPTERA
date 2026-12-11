import { ArrowLeftRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StatsUserRow } from '../../lib/api';
import { SectionCard, StatusPill } from '../ui/Primitives';

type CharacterId = 'tera' | 'femme';
type CompanionMode = 'lit_low' | 'lit_high' | 'pending' | 'broken' | 'weekend';

interface DialogLine {
  text: string;
  sprite: string;
  readHoldMs?: number;
}

interface PokeLine {
  text: string;
  sprite: string;
}

type ChoreoStep =
  | { kind: 'idle'; sprite: string; durationMs: number }
  | { kind: 'talk'; dialogIndex: number }
  | { kind: 'react'; sprite: string; text: string; holdMs: number };

const STORAGE_KEY = 'diptera_mascot_character';

const TERA_SPRITES: Record<string, string> = {
  idle_neutral: '/mascot/idle_neutral.webp',
  lit_happy: '/mascot/lit_happy.webp',
  lit_smug: '/mascot/lit_smug.webp',
  pending_work: '/mascot/pending_work.webp',
  broken_pout: '/mascot/broken_pout.webp',
  poke_react: '/mascot/poke_react.webp',
  talk_happy: '/mascot/talk_happy.webp',
  talk_nag: '/mascot/talk_nag.webp',
};

const FEMME_VERSION = 'v=5';
const UWAH_EXPAND_DELAY_MS = 2278 - 180;
const UWAH_SHRINK_DELAY_MS = 3618 + 250;
const FEMME_SPRITES: Record<string, string> = {
  idle_blink: `/mascot/femme/idle_blink.webp?${FEMME_VERSION}`,
  idle_happy: `/mascot/femme/idle_happy.webp?${FEMME_VERSION}`,
  idle_smug: `/mascot/femme/idle_smug.webp?${FEMME_VERSION}`,
  idle_chill: `/mascot/femme/idle_chill.webp?${FEMME_VERSION}`,
  idle_stare: `/mascot/femme/idle_stare.webp?${FEMME_VERSION}`,
  idle_dance: `/mascot/femme/idle_dance.webp?${FEMME_VERSION}`,
  act_bow: `/mascot/femme/act_bow.webp?${FEMME_VERSION}`,
  act_cheers: `/mascot/femme/act_cheers.webp?${FEMME_VERSION}`,
  act_yes: `/mascot/femme/act_yes.webp?${FEMME_VERSION}`,
  act_win: `/mascot/femme/act_win.webp?${FEMME_VERSION}`,
  act_drink: `/mascot/femme/act_drink.webp?${FEMME_VERSION}`,
  act_drink_uwah: `/mascot/femme/act_drink_uwah.webp?${FEMME_VERSION}`,
  act_broken: `/mascot/femme/act_broken.webp?${FEMME_VERSION}`,
  act_suggest: `/mascot/femme/act_suggest.webp?${FEMME_VERSION}`,
  poke_shock: `/mascot/femme/poke_shock.webp?${FEMME_VERSION}`,
};

const CHOREOGRAPHY: Record<CharacterId, Record<CompanionMode, ChoreoStep[]>> = {
  tera: {
    lit_low: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'lit_happy', durationMs: 6500 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'lit_smug', durationMs: 6500 },
    ],
    lit_high: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'lit_smug', durationMs: 7000 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'lit_happy', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
    ],
    pending: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'pending_work', durationMs: 6500 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'pending_work', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
    ],
    broken: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'broken_pout', durationMs: 6500 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'broken_pout', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
    ],
    weekend: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'lit_smug', durationMs: 7000 },
      { kind: 'idle', sprite: 'idle_neutral', durationMs: 7000 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'lit_happy', durationMs: 6500 },
    ],
  },
  femme: {
    lit_low: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'react', sprite: 'act_cheers', text: 'Cheers~ Ayo isi energi sebentar sebelum pantau lagi!', holdMs: 1200 },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Gulp... Uwah~!! Segar! Oke, lanjut pantau dengan tenang~', holdMs: 2700 },
      { kind: 'idle', sprite: 'idle_happy', durationMs: 6000 },
      { kind: 'idle', sprite: 'idle_dance', durationMs: 5500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 6500 },
    ],
    lit_high: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'react', sprite: 'act_cheers', text: 'Bersulang dulu! Rekor kita makin menyala nih~', holdMs: 1200 },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Mantap sekali! Semangat jaga SOC!', holdMs: 2700 },
      { kind: 'idle', sprite: 'idle_dance', durationMs: 5500 },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_happy', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 6500 },
    ],
    pending: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_stare', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_dance', durationMs: 5000 },
      { kind: 'react', sprite: 'act_cheers', text: 'Belum submit hari ini? Tenang, bersulang sebentar bareng aku~', holdMs: 1200 },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Nah, sekarang ayo kejar case pertamamu!', holdMs: 2700 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 6500 },
    ],
    broken: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_stare', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 6000 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'idle', sprite: 'idle_dance', durationMs: 5000 },
    ],
    weekend: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 6500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_dance', durationMs: 5500 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'react', sprite: 'act_cheers', text: 'Akhir pekan paling pas untuk bersulang santai~', holdMs: 1200 },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Akhir pekan paling enak buat santai~', holdMs: 2700 },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 6500 },
    ],
  },
};

function MiniDayShield({ lit }: { lit: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
      <path
        d="M12 2L20 5.5V12C20 17 16.5 20.8 12 22C7.5 20.8 4 17 4 12V5.5L12 2Z"
        fill={lit ? '#ea580c' : 'var(--muted)'}
      />
      <path
        d="M12 7C13.8 9.2 15.2 11 15 14C15 16.2 13.7 17.5 12 17.5C10.3 17.5 9 16.2 9 14C9 12.2 10.2 10.5 11.2 9.5C11.2 10.8 11.8 11.5 12.3 11.5C11.8 10 11.8 8.3 12 7Z"
        fill={lit ? '#fef08a' : '#e2e8f0'}
      />
    </svg>
  );
}

function deriveMode(streak: StatsUserRow['streak']): CompanionMode {
  const isWeekendToday = streak.weekStrip?.some((d) => d.isToday && d.isWeekend) ?? false;
  if (isWeekendToday && streak.streakStatus !== 'lit') {
    return 'weekend';
  }
  if (streak.streakStatus === 'lit') {
    const isHigh = streak.currentStreak >= 5 || (streak.currentStreak >= streak.bestStreak && streak.currentStreak >= 3);
    return isHigh ? 'lit_high' : 'lit_low';
  }
  if (streak.streakStatus === 'pending_today') {
    return 'pending';
  }
  return 'broken';
}

function buildDialogLines(
  character: CharacterId,
  mode: CompanionMode,
  firstName: string,
  curDays: number,
  bestDays: number,
): DialogLine[] {
  const name = firstName || 'Analis';
  if (character === 'femme') {
    switch (mode) {
      case 'lit_high':
        return [
          {
            text: `Hmph, ${curDays} hari tanpa putus? Cheers untuk konsistensi kelas atasmu, ${name}!`,
            sprite: 'act_cheers',
            readHoldMs: 2400,
          },
          {
            text: `Rekor ${bestDays} hari makin kokoh di tanganmu. Malam ini aku ikut angkat gelas!`,
            sprite: 'act_win',
            readHoldMs: 2400,
          },
          {
            text: `Ritme kerja yang elegan, ${name}. Pertahankan sampai akhir shift ya~`,
            sprite: 'act_drink',
            readHoldMs: 2400,
          },
        ];
      case 'lit_low':
        return [
          {
            text: `Satu lagi beres dengan rapi. Cheers — hari ke-${curDays} sudah aman di genggamanmu, ${name}!`,
            sprite: 'act_cheers',
            readHoldMs: 2300,
          },
          {
            text: `Nice work! Tinggal selangkah demi selangkah untuk menyusul rekor ${bestDays} harimu.`,
            sprite: 'act_yes',
            readHoldMs: 2300,
          },
          {
            text: `Jangan terburu-buru, ${name}. Yang penting setiap laporan keluar bersih dan akurat.`,
            sprite: 'act_suggest',
            readHoldMs: 2400,
          },
        ];
      case 'pending':
        return [
          {
            text: `Ara~ belum ada satu pun case masuk hari ini, ${name}? Sayang lho kalau streak ${curDays} hari menguap.`,
            sprite: 'act_suggest',
            readHoldMs: 2500,
          },
          {
            text: `Antrean sensor terus berdetak. Kirim minimal 1 laporan sebelum pergantian hari WIB ya.`,
            sprite: 'idle_stare',
            readHoldMs: 2400,
          },
          {
            text: `Aku tunggu kabar baik pertamamu malam ini — ayo selesaikan satu kasus dulu~`,
            sprite: 'act_yes',
            readHoldMs: 2300,
          },
        ];
      case 'weekend':
        return [
          {
            text: `Selamat beristirahat di akhir pekan, ${name}. Streak ${curDays} harimu aman dijaga sampai Senin.`,
            sprite: 'act_bow',
            readHoldMs: 2400,
          },
          {
            text: `Tutup dulu radar dashboard-nya sejenak, hari ini waktunya bersantai.`,
            sprite: 'act_drink',
            readHoldMs: 2500,
          },
          {
            text: `Cheers untuk minggu kerja yang solid~ Kita lanjut tancap gas hari Senin nanti.`,
            sprite: 'act_cheers',
            readHoldMs: 2400,
          },
        ];
      case 'broken':
      default:
        return [
          {
            text: `Yah... apinya padam nih, ${name}. Agak hambar rasanya melihat counter kembali ke nol.`,
            sprite: 'act_broken',
            readHoldMs: 2400,
          },
          {
            text: `Dulu kamu pernah menembus ${bestDays} hari berturut-turut. Ayo kita nyalakan lagi dari hari ke-1.`,
            sprite: 'act_suggest',
            readHoldMs: 2400,
          },
          {
            text: `Satu report saja sekarang sudah cukup untuk membuka ronde baru hari ini!`,
            sprite: 'act_yes',
            readHoldMs: 2300,
          },
        ];
    }
  }

  switch (mode) {
    case 'lit_high':
      return [
        {
          text: `Hehe, ${curDays} hari tanpa putus, ${name}! Rekor terbaik ${bestDays} hari makin kokoh.`,
          sprite: 'talk_happy',
          readHoldMs: 2200,
        },
        {
          text: `Telemetry bersih dan streak ${curDays} hari menyala terang. SOC aman di tangan kamu!`,
          sprite: 'lit_smug',
          readHoldMs: 2200,
        },
        {
          text: `Konsistensi kelas A+, ${name}. Pertahankan ritme bagusnya sampai akhir shift ya.`,
          sprite: 'lit_happy',
          readHoldMs: 2200,
        },
      ];
    case 'lit_low':
      return [
        {
          text: `Mantap ${name}! Streak ${curDays} hari berturut-turut menyala. Lanjut jaga ritme hari ini ya!`,
          sprite: 'talk_happy',
          readHoldMs: 2200,
        },
        {
          text: `Report hari ini sudah aman masuk antrean. Tera-Chan bangga sama konsistensi kamu!`,
          sprite: 'lit_happy',
          readHoldMs: 2200,
        },
        {
          text: `Hari ke-${curDays} aman! Sedikit lagi bisa pecahin rekor ${bestDays} hari nih.`,
          sprite: 'lit_smug',
          readHoldMs: 2200,
        },
      ];
    case 'pending':
      return [
        {
          text: `Eh ${name}, hari ini belum ada submit case lho! Yuk kirim minimal 1 alert sebelum ganti hari WIB.`,
          sprite: 'talk_nag',
          readHoldMs: 2300,
        },
        {
          text: `Sayang banget kalau streak ${curDays} hari putus malam ini... ayo gas 1 case dulu!`,
          sprite: 'pending_work',
          readHoldMs: 2300,
        },
        {
          text: `Sensor Wazuh terus jalan nih, tinggal submit 1 report biar streak hari ini langsung menyala.`,
          sprite: 'talk_nag',
          readHoldMs: 2300,
        },
      ];
    case 'weekend':
      return [
        {
          text: `Akhir pekan WIB, ${name}! Streak ${curDays} hari tetap aman tanpa submit. Istirahat dulu ya!`,
          sprite: 'talk_happy',
          readHoldMs: 2300,
        },
        {
          text: `Weekend mode aktif! Tidak perlu kejar streak sampai Senin nanti.`,
          sprite: 'lit_smug',
          readHoldMs: 2200,
        },
      ];
    case 'broken':
    default:
      return [
        {
          text: `Hmph... streak-nya lagi padam nih, ${name}. Ayo mulai nyalakan lagi dari hari ke-1 sekarang!`,
          sprite: 'talk_nag',
          readHoldMs: 2300,
        },
        {
          text: `Jangan lama-lama kosong ya, Tera-Chan nungguin case pertama kamu hari ini.`,
          sprite: 'broken_pout',
          readHoldMs: 2300,
        },
        {
          text: `Pernah tembus ${bestDays} hari lho! Pasti bisa balikin lagi ritmenya hari ini.`,
          sprite: 'talk_nag',
          readHoldMs: 2300,
        },
      ];
  }
}

const POKE_LINES: Record<CharacterId, PokeLine[]> = {
  tera: [
    {
      text: 'Eh?! Jangan dicolek terus dong, nanti fokus monitor Wazuh-nya buyar nih!',
      sprite: 'poke_react',
    },
    {
      text: 'Hehe, hadir! Semua sensor SOC aman, kamu juga semangat terus ya!',
      sprite: 'lit_happy',
    },
    {
      text: 'Siap komandan! Klik aja kapan pun butuh semangat shift.',
      sprite: 'lit_smug',
    },
  ],
  femme: [
    {
      text: 'Eh?! Pelan-pelan dong nyoleknya, nanti gelasku tumpah lho!',
      sprite: 'poke_shock',
    },
    {
      text: 'Butuh teman ngobrol di tengah shift? Tenang, aku masih di sini menemanimu.',
      sprite: 'act_cheers',
    },
    {
      text: 'Bang! Kena deh. Ayo balik fokus pantau alert biar tidak kecolongan.',
      sprite: 'act_yes',
    },
    {
      text: 'Hehe, mood lagi bagus nih~ Yuk beresin antrean alert hari ini bareng!',
      sprite: 'idle_dance',
    },
  ],
};

function readInitialCharacter(): CharacterId {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'femme' ? 'femme' : 'tera';
  } catch {
    return 'tera';
  }
}

interface TeraChanStreakCardProps {
  streak?: StatsUserRow['streak'];
  displayName?: string;
}

export function TeraChanStreakCard({ streak, displayName }: TeraChanStreakCardProps) {
  const firstName = useMemo(() => (displayName || '').trim().split(/\s+/)[0] || 'Analis', [displayName]);
  const mode: CompanionMode = useMemo(() => (streak ? deriveMode(streak) : 'broken'), [streak]);

  const [character, setCharacter] = useState<CharacterId>(readInitialCharacter);
  const spriteMap = character === 'femme' ? FEMME_SPRITES : TERA_SPRITES;
  const defaultSpriteKey =
    character === 'femme' ? (mode === 'broken' ? 'idle_stare' : 'idle_blink') : mode === 'broken' ? 'broken_pout' : 'idle_neutral';

  const [activeSrc, setActiveSrc] = useState<string>(() => spriteMap[defaultSpriteKey]);
  const [prevSrc, setPrevSrc] = useState<string | null>(null);
  const [fadeIn, setFadeIn] = useState(true);
  const [playNonce, setPlayNonce] = useState(0);
  const [expandedFrame, setExpandedFrame] = useState(false);

  const [displayedText, setDisplayedText] = useState('');
  const [isTyping, setIsTyping] = useState(false);

  const curSrcRef = useRef(activeSrc);
  const blobCacheRef = useRef<Record<string, Blob>>({});
  const activeObjUrlRef = useRef<string | null>(null);
  const prevObjUrlRef = useRef<string | null>(null);
  const stepTimerRef = useRef<number | null>(null);
  const typeTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const expandTimerRef = useRef<number | null>(null);
  const shrinkTimerRef = useRef<number | null>(null);
  const justSwitchedRef = useRef(false);

  const lines = useMemo(
    () => buildDialogLines(character, mode, firstName, streak?.currentStreak ?? 0, streak?.bestStreak ?? 0),
    [character, mode, firstName, streak?.currentStreak, streak?.bestStreak],
  );

  // Preload active character's WebP assets; cache one-shot `act_*` assets as Blobs
  // so every replay allocates a fresh blob: URL and always starts cleanly at frame 0.
  useEffect(() => {
    let cancelled = false;
    Object.entries(spriteMap).forEach(([key, src]) => {
      if (key.startsWith('act_')) {
        if (!blobCacheRef.current[src]) {
          fetch(src)
            .then((res) => (res.ok ? res.blob() : null))
            .then((blob) => {
              if (!cancelled && blob) {
                blobCacheRef.current[src] = blob;
              }
            })
            .catch(() => {
              // ignore preload network errors; direct src fallback remains available
            });
        }
      } else {
        const img = new Image();
        img.src = src;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [spriteMap]);

  const clearFrameTimers = useCallback(() => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    if (shrinkTimerRef.current !== null) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }
    setExpandedFrame(false);
  }, []);

  const showSprite = useCallback(
    (nextKey: string, map: Record<string, string>) => {
      const rawNextSrc = map[nextKey] ?? Object.values(map)[0];
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
      clearFrameTimers();

      let nextRenderSrc = rawNextSrc;
      let nextObjUrl: string | null = null;
      if (nextKey.startsWith('act_') && blobCacheRef.current[rawNextSrc]) {
        nextObjUrl = URL.createObjectURL(blobCacheRef.current[rawNextSrc]);
        nextRenderSrc = nextObjUrl;
      }

      if (nextKey === 'act_drink_uwah') {
        expandTimerRef.current = window.setTimeout(() => {
          setExpandedFrame(true);
        }, UWAH_EXPAND_DELAY_MS);
        shrinkTimerRef.current = window.setTimeout(() => {
          setExpandedFrame(false);
        }, UWAH_SHRINK_DELAY_MS);
      }

      const previous = curSrcRef.current;
      const oldPrevObjUrl = prevObjUrlRef.current;
      prevObjUrlRef.current = activeObjUrlRef.current;
      activeObjUrlRef.current = nextObjUrl;
      curSrcRef.current = nextRenderSrc;

      if (oldPrevObjUrl && oldPrevObjUrl !== prevObjUrlRef.current) {
        URL.revokeObjectURL(oldPrevObjUrl);
      }

      if (previous && previous !== nextRenderSrc) {
        setPrevSrc(previous);
        setActiveSrc(nextRenderSrc);
        setFadeIn(false);
        setPlayNonce((n) => n + 1);
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => setFadeIn(true));
        });
        fadeTimerRef.current = window.setTimeout(() => {
          setPrevSrc(null);
          if (prevObjUrlRef.current) {
            URL.revokeObjectURL(prevObjUrlRef.current);
            prevObjUrlRef.current = null;
          }
        }, 240);
      } else {
        setPrevSrc(null);
        if (prevObjUrlRef.current) {
          URL.revokeObjectURL(prevObjUrlRef.current);
          prevObjUrlRef.current = null;
        }
        setActiveSrc(nextRenderSrc);
        setFadeIn(true);
        setPlayNonce((n) => n + 1);
      }
    },
    [clearFrameTimers],
  );

  const clearChoreoTimers = useCallback(() => {
    if (stepTimerRef.current !== null) {
      window.clearTimeout(stepTimerRef.current);
      stepTimerRef.current = null;
    }
    if (typeTimerRef.current !== null) {
      window.clearInterval(typeTimerRef.current);
      typeTimerRef.current = null;
    }
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    clearFrameTimers();
  }, [clearFrameTimers]);

  useEffect(() => {
    return () => {
      clearChoreoTimers();
      if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
      if (activeObjUrlRef.current) {
        URL.revokeObjectURL(activeObjUrlRef.current);
        activeObjUrlRef.current = null;
      }
      if (prevObjUrlRef.current) {
        URL.revokeObjectURL(prevObjUrlRef.current);
        prevObjUrlRef.current = null;
      }
    };
  }, [clearChoreoTimers]);

  const runTalkStep = useCallback(
    (line: DialogLine, map: Record<string, string>, onDone: () => void) => {
      clearChoreoTimers();
      setDisplayedText('');
      setIsTyping(true);
      showSprite(line.sprite, map);

      let pos = 0;
      const text = line.text;
      typeTimerRef.current = window.setInterval(() => {
        pos += 1;
        setDisplayedText(text.slice(0, pos));
        if (pos >= text.length) {
          if (typeTimerRef.current !== null) {
            window.clearInterval(typeTimerRef.current);
            typeTimerRef.current = null;
          }
          setIsTyping(false);
          settleTimerRef.current = window.setTimeout(onDone, line.readHoldMs ?? 2300);
        }
      }, 24);
    },
    [clearChoreoTimers, showSprite],
  );

  const scheduleNextChoreo = useCallback(
    (
      charId: CharacterId,
      nextMode: CompanionMode,
      modeLines: DialogLine[],
      map: Record<string, string>,
      stepIndex: number,
    ) => {
      const seq = CHOREOGRAPHY[charId][nextMode];
      const idx = stepIndex % seq.length;
      const step = seq[idx];

      if (step.kind === 'talk') {
        const line = modeLines[step.dialogIndex % modeLines.length];
        runTalkStep(line, map, () => {
          scheduleNextChoreo(charId, nextMode, modeLines, map, idx + 1);
        });
        return;
      }

      if (step.kind === 'react') {
        runTalkStep({ text: step.text, sprite: step.sprite, readHoldMs: step.holdMs }, map, () => {
          scheduleNextChoreo(charId, nextMode, modeLines, map, idx + 1);
        });
        return;
      }

      showSprite(step.sprite, map);
      stepTimerRef.current = window.setTimeout(() => {
        scheduleNextChoreo(charId, nextMode, modeLines, map, idx + 1);
      }, step.durationMs);
    },
    [runTalkStep, showSprite],
  );

  // Enter calm dialogue-synced loop on mount, streak change, or character switch
  useEffect(() => {
    if (!streak) return;
    if (justSwitchedRef.current) {
      justSwitchedRef.current = false;
      const greeting: DialogLine =
        character === 'femme'
          ? {
              text: `Selamat datang kembali, ${firstName}. Giliran Femme Soule menemani shift SOC-mu hari ini.`,
              sprite: 'act_bow',
              readHoldMs: 2300,
            }
          : {
              text: `Tera-Chan siap bertugas lagi, ${firstName}! Semua sensor SOC tetap dalam pantauan.`,
              sprite: 'talk_happy',
              readHoldMs: 2200,
            };
      runTalkStep(greeting, spriteMap, () => {
        scheduleNextChoreo(character, mode, lines, spriteMap, 1);
      });
      return clearChoreoTimers;
    }

    scheduleNextChoreo(character, mode, lines, spriteMap, 0);
    return clearChoreoTimers;
  }, [
    streak?.streakStatus,
    streak?.currentStreak,
    character,
    mode,
    firstName,
    lines,
    spriteMap,
    runTalkStep,
    scheduleNextChoreo,
    clearChoreoTimers,
  ]);

  const handlePoke = () => {
    clearChoreoTimers();
    const pool = POKE_LINES[character];
    const picked = pool[Math.floor(Math.random() * pool.length)];
    if (character === 'femme' && picked.sprite === 'act_cheers') {
      runTalkStep({ text: picked.text, sprite: 'act_cheers', readHoldMs: 1200 }, spriteMap, () => {
        runTalkStep(
          {
            text: 'Glug... Uwah~!! Segar sekali! Oke, balik pantau SOC lagi~',
            sprite: 'act_drink_uwah',
            readHoldMs: 2700,
          },
          spriteMap,
          () => {
            scheduleNextChoreo(character, mode, lines, spriteMap, 1);
          },
        );
      });
      return;
    }
    runTalkStep({ text: picked.text, sprite: picked.sprite, readHoldMs: 2600 }, spriteMap, () => {
      scheduleNextChoreo(character, mode, lines, spriteMap, 1);
    });
  };

  const handleSwitchCharacter = () => {
    const next: CharacterId = character === 'tera' ? 'femme' : 'tera';
    justSwitchedRef.current = true;
    clearChoreoTimers();
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage failure
    }
    setCharacter(next);
  };

  const charLabel = character === 'femme' ? 'FEMME SOULE' : 'TERA-CHAN';
  const charBadgeLabel = character === 'femme' ? 'FEMME' : 'TERA-CHAN';
  const swapTitle = character === 'femme' ? 'Ganti karakter ke Tera-Chan' : 'Ganti karakter ke Femme Soule';

  const dotCls =
    mode === 'pending'
      ? 'bg-amber-400'
      : mode === 'broken'
        ? 'bg-rose-500'
        : character === 'femme'
          ? 'bg-fuchsia-400'
          : mode === 'lit_high' || mode === 'weekend'
            ? 'bg-sky-400'
            : 'bg-emerald-500';

  const glowCls =
    mode === 'pending'
      ? 'bg-amber-400'
      : mode === 'broken'
        ? 'bg-rose-500'
        : character === 'femme'
          ? 'bg-fuchsia-400'
          : 'bg-sky-400';

  const pillStatus =
    streak?.streakStatus === 'lit' || mode === 'weekend'
      ? 'completed'
      : streak?.streakStatus === 'pending_today'
        ? 'pending'
        : 'failed';

  const pillLabel =
    mode === 'weekend'
      ? 'Weekend Aman'
      : streak?.streakStatus === 'lit'
        ? mode === 'lit_high'
          ? 'Menyala Terus'
          : 'Menyala'
        : streak?.streakStatus === 'pending_today'
          ? 'Belum Submit'
          : 'Terputus';

  const spriteFrameCls =
    character === 'femme'
      ? 'h-[178px] w-auto max-w-none shrink-0 object-bottom origin-bottom group-hover:scale-[1.03]'
      : 'w-full h-full object-contain object-bottom scale-[1.03] origin-bottom group-hover:scale-[1.06]';

  return (
    <SectionCard className="lg:col-span-6 h-full" title="Weekday Streak (WIB)">
      {streak ? (
        <div className="space-y-3.5">
          <div className="flex flex-col sm:flex-row items-stretch gap-3.5">
            {/* Companion Monitor Frame */}
            <div
              className={`relative shrink-0 mx-auto sm:mx-0 h-[252px] rounded-xl bg-[var(--mascot-bezel)] overflow-hidden flex flex-col shadow-xs transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                expandedFrame && character === 'femme' ? 'w-[288px] max-w-full' : 'w-[168px]'
              }`}
            >
              <div className="relative z-20 px-2.5 py-1.5 bg-[var(--mascot-bezel-bar)] backdrop-blur-xs border-b border-[var(--line)] flex items-center justify-between gap-1 text-xs font-mono-tabular">
                <span className="inline-flex items-center gap-1.5 font-bold tracking-wide text-[var(--text)] truncate">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                  {charBadgeLabel}
                </span>
                <button
                  type="button"
                  onClick={handleSwitchCharacter}
                  title={swapTitle}
                  aria-label={swapTitle}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[10px] font-semibold text-[var(--ws-accent-text)] transition-colors shrink-0 cursor-pointer"
                >
                  <ArrowLeftRight className="w-2.5 h-2.5" />
                  <span>{character === 'femme' ? 'Tera' : 'Femme'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handlePoke}
                title={`Klik ${charLabel} untuk menyapa`}
                aria-label={`Maskot ${charLabel} — klik untuk interaksi`}
                className="group relative flex-1 soc-screen-bg flex items-end justify-center overflow-hidden rounded-b-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ws-accent)] cursor-pointer"
              >
                <div
                  className={`absolute inset-x-3 bottom-4 h-36 rounded-full blur-2xl opacity-35 pointer-events-none transition-colors duration-300 ${glowCls}`}
                />
                {prevSrc && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-10 flex items-end justify-center"
                  >
                    <img
                      src={prevSrc}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      className={`transition-opacity duration-200 ease-out pointer-events-none select-none ${spriteFrameCls} ${
                        fadeIn ? 'opacity-0' : 'opacity-100'
                      }`}
                    />
                  </div>
                )}
                <img
                  key={`${playNonce}:${activeSrc}`}
                  src={activeSrc}
                  alt={`${charLabel} SOC Companion`}
                  draggable={false}
                  className={`relative z-20 transition-[opacity,transform] duration-200 ease-out select-none ${spriteFrameCls} ${
                    fadeIn ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </button>

              {/* Bezel border overlay sits ABOVE character (z-30) so sprite is cleanly overlapped/clipped */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-30 rounded-xl border border-[var(--line-strong)]"
              />
            </div>

            {/* Centered Speech Bubble + Streak Counter */}
            <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
              <div className="relative bubble-arrow-left rounded-xl border border-[var(--line-strong)] bg-[var(--surface-2)] px-4 py-3.5 min-h-[124px] flex flex-col items-center justify-center text-center gap-1.5">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--ws-accent-text)]">
                  {charLabel}
                </span>
                <p className="text-sm sm:text-[15px] leading-relaxed text-[var(--text)] font-medium min-h-[46px] flex items-center justify-center">
                  <span>
                    {displayedText}
                    {isTyping && <span className="typing-cursor" />}
                  </span>
                </p>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-2xl font-bold font-mono-tabular text-[var(--text)]">
                    {streak.currentStreak} Hari
                  </span>
                  <StatusPill status={pillStatus} label={pillLabel} />
                </div>
                <div className="text-xs font-mono-tabular text-[var(--muted)]">
                  Rekor terbaik: <strong className="text-[var(--text)]">{streak.bestStreak} hari</strong> (Sabtu–Minggu aman)
                </div>
              </div>
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold text-[var(--text-2)] mb-2">Aktivitas Senin – Minggu (WIB)</div>
            <div className="grid grid-cols-7 gap-1.5">
              {streak.weekStrip.map((day) => (
                <div
                  key={day.dateKey}
                  title={`${day.label} (${day.dateKey})`}
                  className={`rounded-lg border py-2 px-1 text-center space-y-1 ${
                    day.active
                      ? 'bg-[var(--green-bg)] border-[var(--green-line)] text-[var(--green)]'
                      : day.isToday
                        ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                        : day.isWeekend
                          ? 'bg-[var(--control)] border-[var(--line)] text-[var(--muted)] opacity-75'
                          : 'bg-[var(--surface-2)] border-[var(--line)] text-[var(--muted)]'
                  }`}
                >
                  <div className="text-xs font-mono-tabular font-semibold">{day.label}</div>
                  <div className="flex justify-center">
                    <MiniDayShield lit={day.active} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="py-12 text-center text-xs text-[var(--muted)]">Memuat data streak...</div>
      )}
    </SectionCard>
  );
}
