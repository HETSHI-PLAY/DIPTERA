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

interface PokeReaction {
  text: string;
  sprite: string;
  silent?: boolean;
  chainNext?: { text: string; sprite: string };
}

type ChoreoStep =
  | { kind: 'idle'; sprite: string; durationMs: number }
  | { kind: 'emote'; sprite: string; durationMs: number }
  | { kind: 'talk'; dialogIndex: number }
  | { kind: 'react'; sprite: string; text: string; holdMs?: number };

interface SpriteMeta {
  durationMs: number;
  oneShot: boolean;
  core?: boolean;
  expand?: { atMs: number; shrinkAtMs: number; widthPx: number };
}

type WIBTimeSlot = 'morning' | 'day' | 'night';

const STORAGE_KEY = 'diptera_mascot_character';
const DEFER_PRELOAD_DELAY_MS = 1200;
const POKE_COMBO_WINDOW_MS = 6000;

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

const FEMME_VERSION = 'v=6';
const FEMME_SPRITES: Record<string, string> = {
  // Core & expressive looping idles
  idle_blink: `/mascot/femme/idle_blink.webp?${FEMME_VERSION}`,
  idle_happy: `/mascot/femme/idle_happy.webp?${FEMME_VERSION}`,
  idle_smug: `/mascot/femme/idle_smug.webp?${FEMME_VERSION}`,
  idle_chill: `/mascot/femme/idle_chill.webp?${FEMME_VERSION}`,
  idle_stare: `/mascot/femme/idle_stare.webp?${FEMME_VERSION}`,
  idle_dance: `/mascot/femme/idle_dance.webp?${FEMME_VERSION}`,
  idle_sideeye: `/mascot/femme/idle_sideeye.webp?${FEMME_VERSION}`,
  idle_sleepy: `/mascot/femme/idle_sleepy.webp?${FEMME_VERSION}`,
  idle_blush: `/mascot/femme/idle_blush.webp?${FEMME_VERSION}`,
  idle_curious: `/mascot/femme/idle_curious.webp?${FEMME_VERSION}`,
  idle_pout: `/mascot/femme/idle_pout.webp?${FEMME_VERSION}`,
  idle_bounce: `/mascot/femme/idle_bounce.webp?${FEMME_VERSION}`,
  act_shuffle: `/mascot/femme/act_shuffle.webp?${FEMME_VERSION}`,
  // Anti-snap one-shot actions
  act_bow: `/mascot/femme/act_bow.webp?${FEMME_VERSION}`,
  act_cheers: `/mascot/femme/act_cheers.webp?${FEMME_VERSION}`,
  act_cheers_hype: `/mascot/femme/act_cheers_hype.webp?${FEMME_VERSION}`,
  act_yes: `/mascot/femme/act_yes.webp?${FEMME_VERSION}`,
  act_yes_wink: `/mascot/femme/act_yes_wink.webp?${FEMME_VERSION}`,
  act_win: `/mascot/femme/act_win.webp?${FEMME_VERSION}`,
  act_drink: `/mascot/femme/act_drink.webp?${FEMME_VERSION}`,
  act_drink_uwah: `/mascot/femme/act_drink_uwah.webp?${FEMME_VERSION}`,
  act_drink_ko: `/mascot/femme/act_drink_ko.webp?${FEMME_VERSION}`,
  act_broken: `/mascot/femme/act_broken.webp?${FEMME_VERSION}`,
  act_suggest: `/mascot/femme/act_suggest.webp?${FEMME_VERSION}`,
  act_suggest_smug: `/mascot/femme/act_suggest_smug.webp?${FEMME_VERSION}`,
  act_gasp: `/mascot/femme/act_gasp.webp?${FEMME_VERSION}`,
  act_relief: `/mascot/femme/act_relief.webp?${FEMME_VERSION}`,
  // Interactive poke reactions & mini-gags
  poke_shock: `/mascot/femme/poke_shock.webp?${FEMME_VERSION}`,
  poke_peek: `/mascot/femme/poke_peek.webp?${FEMME_VERSION}`,
  poke_rock: `/mascot/femme/poke_rock.webp?${FEMME_VERSION}`,
  poke_flip_shot: `/mascot/femme/poke_flip_shot.webp?${FEMME_VERSION}`,
  poke_splat: `/mascot/femme/poke_splat.webp?${FEMME_VERSION}`,
};

const SPRITE_META: Record<string, SpriteMeta> = {
  // Core looping sprites
  idle_blink: { durationMs: 1980, oneShot: false, core: true },
  idle_happy: { durationMs: 1980, oneShot: false, core: true },
  idle_smug: { durationMs: 1980, oneShot: false, core: true },
  idle_chill: { durationMs: 1980, oneShot: false },
  idle_stare: { durationMs: 1980, oneShot: false, core: true },
  idle_dance: { durationMs: 497, oneShot: false, core: true },
  idle_sideeye: { durationMs: 2010, oneShot: false },
  idle_sleepy: { durationMs: 2010, oneShot: false },
  idle_blush: { durationMs: 2010, oneShot: false },
  idle_curious: { durationMs: 2010, oneShot: false },
  idle_pout: { durationMs: 2010, oneShot: false },
  idle_bounce: { durationMs: 1005, oneShot: false },
  act_shuffle: { durationMs: 1742, oneShot: false },
  act_suggest: { durationMs: 3545, oneShot: false },
  poke_shock: { durationMs: 1980, oneShot: false },
  // One-shot animated sprites (always replayed from frame 0 via blob: URL)
  act_bow: { durationMs: 2200, oneShot: true, core: true },
  act_cheers: { durationMs: 1850, oneShot: true, core: true },
  act_cheers_hype: { durationMs: 2306, oneShot: true, core: true },
  act_yes: { durationMs: 1800, oneShot: true },
  act_yes_wink: { durationMs: 1876, oneShot: true },
  act_win: { durationMs: 2100, oneShot: true },
  act_drink: { durationMs: 3750, oneShot: true },
  act_broken: { durationMs: 2200, oneShot: true },
  act_suggest_smug: { durationMs: 2272, oneShot: true },
  act_gasp: { durationMs: 2088, oneShot: true },
  act_relief: { durationMs: 2238, oneShot: true },
  act_drink_uwah: {
    durationMs: 3618,
    oneShot: true,
    core: true,
    expand: { atMs: 2098, shrinkAtMs: 3868, widthPx: 288 },
  },
  act_drink_ko: {
    durationMs: 4084,
    oneShot: true,
    expand: { atMs: 88, shrinkAtMs: 4334, widthPx: 274 },
  },
  poke_peek: { durationMs: 2546, oneShot: true },
  poke_rock: { durationMs: 2546, oneShot: true },
  poke_flip_shot: { durationMs: 2277, oneShot: true },
  poke_splat: { durationMs: 2538, oneShot: true },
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
      { kind: 'idle', sprite: 'idle_happy', durationMs: 4200 },
      { kind: 'react', sprite: 'act_cheers', text: 'Cheers sebentar~ Biar shift hari ini terasa ringan!' },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Gulp... Uwah~!! Segar! Yuk lanjut pantau lagi.' },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4200 },
      { kind: 'emote', sprite: 'idle_dance', durationMs: 3800 },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 3600 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'emote', sprite: 'poke_flip_shot', durationMs: 2600 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4400 },
      { kind: 'talk', dialogIndex: 3 },
      { kind: 'talk', dialogIndex: 4 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 4500 },
      { kind: 'talk', dialogIndex: 5 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4800 },
    ],
    lit_high: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'emote', sprite: 'idle_bounce', durationMs: 3200 },
      { kind: 'idle', sprite: 'idle_happy', durationMs: 3800 },
      { kind: 'react', sprite: 'act_cheers_hype', text: 'Rekor terus menanjak! Angkat gelas dulu untuk tim SOC~' },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Mantap sekali! Pertahankan ritmenya!' },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'emote', sprite: 'idle_dance', durationMs: 4200 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 3800 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'talk', dialogIndex: 3 },
      { kind: 'emote', sprite: 'poke_rock', durationMs: 2700 },
      { kind: 'idle', sprite: 'idle_happy', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 4 },
      { kind: 'talk', dialogIndex: 5 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4800 },
    ],
    pending: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_curious', durationMs: 4500 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'emote', sprite: 'poke_peek', durationMs: 2800 },
      { kind: 'idle', sprite: 'idle_stare', durationMs: 4200 },
      { kind: 'react', sprite: 'act_cheers', text: 'Belum submit hari ini? Isi energi bareng aku dulu~' },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Nah, ayo kejar case pertamamu!' },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4000 },
      { kind: 'talk', dialogIndex: 3 },
      { kind: 'emote', sprite: 'idle_dance', durationMs: 3600 },
      { kind: 'idle', sprite: 'idle_sideeye', durationMs: 4000 },
      { kind: 'talk', dialogIndex: 4 },
      { kind: 'talk', dialogIndex: 5 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4800 },
    ],
    broken: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_stare', durationMs: 4600 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'emote', sprite: 'idle_bounce', durationMs: 3000 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 3 },
      { kind: 'idle', sprite: 'idle_pout', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 4 },
      { kind: 'talk', dialogIndex: 5 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 4600 },
    ],
    weekend: [
      { kind: 'talk', dialogIndex: 0 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 4800 },
      { kind: 'talk', dialogIndex: 1 },
      { kind: 'emote', sprite: 'idle_dance', durationMs: 4000 },
      { kind: 'idle', sprite: 'idle_happy', durationMs: 4200 },
      { kind: 'talk', dialogIndex: 2 },
      { kind: 'react', sprite: 'act_cheers', text: 'Akhir pekan paling pas buat bersulang santai~' },
      { kind: 'react', sprite: 'act_drink_uwah', text: 'Glug... Uwah~!! Waktunya rehat sejenak~' },
      { kind: 'idle', sprite: 'idle_smug', durationMs: 4500 },
      { kind: 'talk', dialogIndex: 3 },
      { kind: 'emote', sprite: 'poke_flip_shot', durationMs: 2600 },
      { kind: 'idle', sprite: 'idle_chill', durationMs: 4800 },
      { kind: 'talk', dialogIndex: 4 },
      { kind: 'talk', dialogIndex: 5 },
      { kind: 'idle', sprite: 'idle_blink', durationMs: 5000 },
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

function getWIBTimeSlot(): WIBTimeSlot {
  const hourWIB = (new Date().getUTCHours() + 7) % 24;
  if (hourWIB >= 6 && hourWIB < 11) return 'morning';
  if (hourWIB >= 11 && hourWIB < 18) return 'day';
  return 'night';
}

function computeTalkTiming(spriteKey: string, text: string, explicitHoldMs?: number): { charIntervalMs: number; readHoldMs: number } {
  const charIntervalMs = 24;
  const typingMs = text.length * charIntervalMs;
  const baseReadMs = Math.min(2400, Math.max(1250, 850 + text.length * 20));
  const readHoldMs = explicitHoldMs ?? baseReadMs;
  const meta = SPRITE_META[spriteKey];
  if (meta?.oneShot) {
    const totalTargetMs = Math.max(typingMs + readHoldMs, meta.durationMs + 280);
    return { charIntervalMs, readHoldMs: Math.max(950, totalTargetMs - typingMs) };
  }
  return { charIntervalMs, readHoldMs };
}

function buildDialogLines(
  character: CharacterId,
  mode: CompanionMode,
  firstName: string,
  curDays: number,
  bestDays: number,
  timeSlot: WIBTimeSlot,
): DialogLine[] {
  const name = firstName || 'Analis';
  if (character === 'femme') {
    const timeLine = (morning: DialogLine, day: DialogLine, night: DialogLine): DialogLine =>
      timeSlot === 'morning' ? morning : timeSlot === 'day' ? day : night;

    switch (mode) {
      case 'lit_high':
        return [
          {
            text: `Cheers untuk rekor ${curDays} hari tanpa putus, ${name}!`,
            sprite: 'act_cheers',
          },
          {
            text: `Rekor ${bestDays} hari makin kokoh! Malam ini aku ikut selebrasi!`,
            sprite: 'act_win',
          },
          {
            text: `Antrean beres, semua rapi tersusun. Kerja bagus, ${name}!`,
            sprite: 'act_shuffle',
          },
          {
            text: `Yakin tadi alert-nya cuma False Positive? Mata jeli kita tetap waspada lho~`,
            sprite: 'idle_sideeye',
          },
          {
            text: `Dipuji atasan? Jangan merah dong, memang layak dirayakan kok~`,
            sprite: 'idle_blush',
          },
          timeLine(
            {
              text: `Pagi yang cerah buat tambah streak, ${name}! Ritme sudah on fire~`,
              sprite: 'act_yes_wink',
            },
            {
              text: `Shift siang aman terkendali. Pelan tapi pasti sampai selesai~`,
              sprite: 'act_drink',
            },
            {
              text: `Jaga malam gini memang paling enak ditemani segelas biar nggak ngantuk...`,
              sprite: 'idle_sleepy',
            },
          ),
        ];
      case 'lit_low':
        return [
          {
            text: `Satu lagi beres! Hari ke-${curDays} aman di tanganmu, ${name}.`,
            sprite: 'act_cheers',
          },
          {
            text: `Bang! Sedikit lagi menyusul rekor ${bestDays} harimu, lanjutkan!`,
            sprite: 'act_yes_wink',
          },
          {
            text: `Sambil kuacak ulang prioritas alert, pastikan tidak ada yang terlewat.`,
            sprite: 'act_shuffle',
          },
          {
            text: `Oh, hampir saja ketinggalan cek IP attacker-nya! Untung teliti.`,
            sprite: 'act_gasp',
          },
          {
            text: `Pelan tapi bersih dan akurat—itu gaya analis andalan kita~`,
            sprite: 'act_suggest',
          },
          timeLine(
            {
              text: `Energi pagi masih penuh nih! Yuk bereskan satu per satu.`,
              sprite: 'idle_bounce',
            },
            {
              text: `Tengah hari begini paling pas jaga fokus biar laporan keluar mulus.`,
              sprite: 'act_yes',
            },
            {
              text: `Hooam... shift malam memang sunyi, untung log-nya masih bersahabat.`,
              sprite: 'idle_sleepy',
            },
          ),
        ];
      case 'pending':
        return [
          {
            text: `Ara~ belum ada case masuk hari ini, ${name}? Sayang lho streak ${curDays} harimu.`,
            sprite: 'act_suggest_smug',
          },
          {
            text: `Antrean sensor terus berdetak... kita intip dulu ada alert apa saja ya.`,
            sprite: 'idle_curious',
          },
          {
            text: `Kubilang sih satu laporan sebelum ganti hari WIB itu gampang buatmu~`,
            sprite: 'act_suggest',
          },
          {
            text: `Hm? Benaran belum pilih satu alert pun dari antrean?`,
            sprite: 'idle_sideeye',
          },
          {
            text: `Ayo ambil satu kasus paling ringan dulu, sisanya biar mengalir!`,
            sprite: 'act_yes_wink',
          },
          timeLine(
            {
              text: `Mumpung masih pagi, amankan streak ke-${curDays} lebih awal yuk!`,
              sprite: 'idle_bounce',
            },
            {
              text: `Jangan nunggu sore mepet, nanti antrean keburu menumpuk lho.`,
              sprite: 'act_shuffle',
            },
            {
              text: `Sudah malam nih, ${name}... kirim satu case sebelum jam 00:00 WIB ya.`,
              sprite: 'idle_sleepy',
            },
          ),
        ];
      case 'weekend':
        return [
          {
            text: `Selamat akhir pekan, ${name}. Streak ${curDays} harimu aman sampai Senin!`,
            sprite: 'act_bow',
          },
          {
            text: `Tutup dulu radar dashboard sejenak—hari ini waktunya menarik napas lega.`,
            sprite: 'act_relief',
          },
          {
            text: `Cheers untuk minggu kerja yang solid~ Kita lanjut tancap gas Senin.`,
            sprite: 'act_cheers',
          },
          {
            text: `Sesekali aku santai minum tanpa buru-buru mengejar deadline case~`,
            sprite: 'act_drink',
          },
          {
            text: `Lho, masih buka Diptera pas weekend? Jangan-jangan kamu kangen aku ya?`,
            sprite: 'idle_blush',
          },
          timeLine(
            {
              text: `Pagi akhir pekan paling enak buat rebahan tanpa bunyi alert~`,
              sprite: 'idle_chill',
            },
            {
              text: `Nikmati hari liburmu, biar sensor jalan di background saja.`,
              sprite: 'act_relief',
            },
            {
              text: `Malam minggu tenang... bahkan aku hampir ketiduran saking damainya.`,
              sprite: 'idle_sleepy',
            },
          ),
        ];
      case 'broken':
      default:
        return [
          {
            text: `Yah... streak-nya padam nih, ${name}. Agak hambar melihat angka kembali nol.`,
            sprite: 'act_broken',
          },
          {
            text: `Hmph... ayo jangan biarkan kosong terlalu lama, aku agak bete lihatnya.`,
            sprite: 'idle_pout',
          },
          {
            text: `Kamu pernah tembus ${bestDays} hari lho. Satu report cukup untuk mulai ronde baru!`,
            sprite: 'act_suggest_smug',
          },
          {
            text: `Halah, kebanyakan begadang minum ya semalam sampai lupa submit~?`,
            sprite: 'act_drink_ko',
          },
          {
            text: `Yuk ambil satu alert di antrean dan nyalakan lagi api hari ke-1!`,
            sprite: 'act_yes',
          },
          timeLine(
            {
              text: `Hari baru, peluang baru! Ayo nyalakan ulang dari pagi ini.`,
              sprite: 'idle_curious',
            },
            {
              text: `Masih sempat kejar satu laporan hari ini, biar malam nanti lega~`,
              sprite: 'act_relief',
            },
            {
              text: `Sebelum shift malam selesai, yuk tutup hari dengan 1 case pertama!`,
              sprite: 'idle_sleepy',
            },
          ),
        ];
    }
  }

  switch (mode) {
    case 'lit_high':
      return [
        {
          text: `Hehe, ${curDays} hari tanpa putus, ${name}! Rekor terbaik ${bestDays} hari makin kokoh.`,
          sprite: 'talk_happy',
        },
        {
          text: `Telemetry bersih dan streak ${curDays} hari menyala terang. SOC aman di tangan kamu!`,
          sprite: 'lit_smug',
        },
        {
          text: `Konsistensi kelas A+, ${name}. Pertahankan ritme bagusnya sampai akhir shift ya.`,
          sprite: 'lit_happy',
        },
        {
          text:
            timeSlot === 'night'
              ? `Shift malam dengan streak ${curDays} hari! Tera-Chan tetap siaga menemanimu.`
              : `Semua sensor Wazuh dan IRIS dalam pantauan optimal hari ini!`,
          sprite: 'talk_happy',
        },
      ];
    case 'lit_low':
      return [
        {
          text: `Mantap ${name}! Streak ${curDays} hari berturut-turut menyala. Lanjut jaga ritme hari ini ya!`,
          sprite: 'talk_happy',
        },
        {
          text: `Report hari ini sudah aman masuk antrean. Tera-Chan bangga sama konsistensi kamu!`,
          sprite: 'lit_happy',
        },
        {
          text: `Hari ke-${curDays} aman! Sedikit lagi bisa pecahin rekor ${bestDays} hari nih.`,
          sprite: 'lit_smug',
        },
        {
          text: `Langkah kecil setiap hari bikin statistik tim makin solid, semangat terus!`,
          sprite: 'lit_happy',
        },
      ];
    case 'pending':
      return [
        {
          text: `Eh ${name}, hari ini belum ada submit case lho! Yuk kirim minimal 1 alert sebelum ganti hari WIB.`,
          sprite: 'talk_nag',
        },
        {
          text: `Sayang banget kalau streak ${curDays} hari putus malam ini... ayo gas 1 case dulu!`,
          sprite: 'pending_work',
        },
        {
          text: `Sensor Wazuh terus jalan nih, tinggal submit 1 report biar streak hari ini langsung menyala.`,
          sprite: 'talk_nag',
        },
        {
          text:
            timeSlot === 'night'
              ? `Waktunya mepet pergantian hari WIB nih! Satu submit lagi sebelum tidur ya.`
              : `Ada antrean yang siap dianalisis tuh, Tera-Chan bantu pantau dari sini!`,
          sprite: 'pending_work',
        },
      ];
    case 'weekend':
      return [
        {
          text: `Akhir pekan WIB, ${name}! Streak ${curDays} hari tetap aman tanpa submit. Istirahat dulu ya!`,
          sprite: 'talk_happy',
        },
        {
          text: `Weekend mode aktif! Tidak perlu kejar streak sampai Senin nanti.`,
          sprite: 'lit_smug',
        },
        {
          text: `Semoga akhir pekannya santai, nanti hari Senin kita kejar rekor ${bestDays} hari lagi!`,
          sprite: 'lit_happy',
        },
      ];
    case 'broken':
    default:
      return [
        {
          text: `Hmph... streak-nya lagi padam nih, ${name}. Ayo mulai nyalakan lagi dari hari ke-1 sekarang!`,
          sprite: 'talk_nag',
        },
        {
          text: `Jangan lama-lama kosong ya, Tera-Chan nungguin case pertama kamu hari ini.`,
          sprite: 'broken_pout',
        },
        {
          text: `Pernah tembus ${bestDays} hari lho! Pasti bisa balikin lagi ritmenya hari ini.`,
          sprite: 'talk_nag',
        },
      ];
  }
}

const POKE_POOL: Record<CharacterId, PokeReaction[]> = {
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
    {
      text: 'Lagi ngebut beresin antrean? Tera-Chan bantu awasi metriknya ya!',
      sprite: 'talk_happy',
    },
  ],
  femme: [
    {
      text: 'Eh?! Pelan-pelan dong nyoleknya, nanti gelasku tumpah lho!',
      sprite: 'poke_shock',
    },
    {
      text: 'Butuh penyegar di tengah shift? Ayo bersulang dulu~',
      sprite: 'act_cheers_hype',
      chainNext: {
        text: 'Glug... Uwah~!! Segar sekali! Oke, balik pantau SOC lagi~',
        sprite: 'act_drink_uwah',
      },
    },
    {
      text: 'Bang! Kena deh. Jangan lengah, pantau alert yang mencurigakan ya.',
      sprite: 'act_yes_wink',
    },
    {
      text: 'Whoa?! Mengagetkan saja! Kubayangkan tadi ada alert kritikal masuk.',
      sprite: 'act_gasp',
    },
    {
      text: 'Psst... lagi sibuk ya? Tenang, aku cuma ngintip dari bawah kok.',
      sprite: 'poke_peek',
    },
    {
      text: '',
      sprite: 'poke_flip_shot',
      silent: true,
    },
    {
      text: '',
      sprite: 'poke_rock',
      silent: true,
    },
    {
      text: 'E-eh, kenapa lihat-lihat sambil senyum begitu? Fokus ke dashboard sana...',
      sprite: 'idle_blush',
    },
    {
      text: 'Hm? Ada IP aneh yang bikin curiga lagi di log Wazuh?',
      sprite: 'idle_sideeye',
    },
    {
      text: 'Sebentar... kuatur dulu antrean laporannya biar kelihatan lebih rapi~',
      sprite: 'act_shuffle',
    },
    {
      text: 'Mood lagi bagus nih! Yuk beresin antrean alert hari ini bareng~',
      sprite: 'idle_bounce',
    },
    {
      text: 'Gulp... eh, agak kebanyakan tadi... pusing dikit tapi aku baik-baik saja~',
      sprite: 'act_drink_ko',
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
  const [expandedWidth, setExpandedWidth] = useState<number | null>(null);

  const [displayedText, setDisplayedText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [isSilent, setIsSilent] = useState(false);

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
  const pokeBagRef = useRef<Record<CharacterId, number[]>>({ tera: [], femme: [] });
  const pokeComboRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });

  const wibSlot = getWIBTimeSlot();
  const lines = useMemo(
    () => buildDialogLines(character, mode, firstName, streak?.currentStreak ?? 0, streak?.bestStreak ?? 0, wibSlot),
    [character, mode, firstName, streak?.currentStreak, streak?.bestStreak, wibSlot],
  );

  // Staged preload: load core sprites immediately and defer secondary sprites
  // so initial render stays fast; one-shot sprites use Blob URLs to always restart at frame 0.
  useEffect(() => {
    let cancelled = false;
    const entries = Object.entries(spriteMap);

    const preloadOne = (key: string, src: string) => {
      const meta = SPRITE_META[key];
      if (meta?.oneShot) {
        if (!blobCacheRef.current[src]) {
          fetch(src)
            .then((res) => (res.ok ? res.blob() : null))
            .then((blob) => {
              if (!cancelled && blob) {
                blobCacheRef.current[src] = blob;
              }
            })
            .catch(() => {
              // fallback gracefully to direct src
            });
        }
      } else {
        const img = new Image();
        img.src = src;
      }
    };

    const coreEntries = character === 'femme' ? entries.filter(([k]) => SPRITE_META[k]?.core) : entries;
    const secondaryEntries = character === 'femme' ? entries.filter(([k]) => !SPRITE_META[k]?.core) : [];

    coreEntries.forEach(([k, src]) => preloadOne(k, src));
    const deferTimer =
      secondaryEntries.length > 0
        ? window.setTimeout(() => {
            if (!cancelled) {
              secondaryEntries.forEach(([k, src]) => preloadOne(k, src));
            }
          }, DEFER_PRELOAD_DELAY_MS)
        : null;

    return () => {
      cancelled = true;
      if (deferTimer !== null) window.clearTimeout(deferTimer);
    };
  }, [character, spriteMap]);

  const clearFrameTimers = useCallback(() => {
    if (expandTimerRef.current !== null) {
      window.clearTimeout(expandTimerRef.current);
      expandTimerRef.current = null;
    }
    if (shrinkTimerRef.current !== null) {
      window.clearTimeout(shrinkTimerRef.current);
      shrinkTimerRef.current = null;
    }
    setExpandedWidth(null);
  }, []);

  const showSprite = useCallback(
    (nextKey: string, map: Record<string, string>) => {
      const rawNextSrc = map[nextKey] ?? Object.values(map)[0];
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
      clearFrameTimers();

      const meta = SPRITE_META[nextKey];
      let nextRenderSrc = rawNextSrc;
      let nextObjUrl: string | null = null;
      if (meta?.oneShot) {
        const cachedBlob = blobCacheRef.current[rawNextSrc];
        if (cachedBlob) {
          nextObjUrl = URL.createObjectURL(cachedBlob);
          nextRenderSrc = nextObjUrl;
        } else {
          // Warm blob cache immediately on demand if secondary preload hasn't completed yet
          fetch(rawNextSrc)
            .then((res) => (res.ok ? res.blob() : null))
            .then((blob) => {
              if (blob) blobCacheRef.current[rawNextSrc] = blob;
            })
            .catch(() => {});
        }
      }

      if (meta?.expand) {
        const { atMs, shrinkAtMs, widthPx } = meta.expand;
        expandTimerRef.current = window.setTimeout(() => {
          setExpandedWidth(widthPx);
        }, atMs);
        shrinkTimerRef.current = window.setTimeout(() => {
          setExpandedWidth(null);
        }, shrinkAtMs);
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
        }, 340);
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
      setIsSilent(false);
      setDisplayedText('');
      setIsTyping(true);
      showSprite(line.sprite, map);

      const text = line.text;
      const { charIntervalMs, readHoldMs } = computeTalkTiming(line.sprite, text, line.readHoldMs);
      let pos = 0;
      typeTimerRef.current = window.setInterval(() => {
        pos += 1;
        setDisplayedText(text.slice(0, pos));
        if (pos >= text.length) {
          if (typeTimerRef.current !== null) {
            window.clearInterval(typeTimerRef.current);
            typeTimerRef.current = null;
          }
          setIsTyping(false);
          settleTimerRef.current = window.setTimeout(onDone, readHoldMs);
        }
      }, charIntervalMs);
    },
    [clearChoreoTimers, showSprite],
  );

  const runSilentStep = useCallback(
    (spriteKey: string, durationMs: number, map: Record<string, string>, onDone: () => void) => {
      clearChoreoTimers();
      setDisplayedText('');
      setIsTyping(false);
      setIsSilent(true);
      showSprite(spriteKey, map);
      const effectiveMs = SPRITE_META[spriteKey]?.oneShot
        ? Math.max(durationMs, (SPRITE_META[spriteKey]?.durationMs ?? durationMs) + 220)
        : durationMs;
      stepTimerRef.current = window.setTimeout(onDone, effectiveMs);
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

      if (step.kind === 'emote') {
        runSilentStep(step.sprite, step.durationMs, map, () => {
          scheduleNextChoreo(charId, nextMode, modeLines, map, idx + 1);
        });
        return;
      }

      showSprite(step.sprite, map);
      stepTimerRef.current = window.setTimeout(() => {
        scheduleNextChoreo(charId, nextMode, modeLines, map, idx + 1);
      }, step.durationMs);
    },
    [runSilentStep, runTalkStep, showSprite],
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
            }
          : {
              text: `Tera-Chan siap bertugas lagi, ${firstName}! Semua sensor SOC tetap dalam pantauan.`,
              sprite: 'talk_happy',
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

  const drawFromPokeBag = (charId: CharacterId, poolLen: number): number => {
    let bag = pokeBagRef.current[charId];
    if (!bag || bag.length === 0) {
      bag = Array.from({ length: poolLen }, (_, i) => i);
      for (let i = bag.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      pokeBagRef.current[charId] = bag;
    }
    return bag.pop() ?? 0;
  };

  const handlePoke = () => {
    clearChoreoTimers();
    const now = Date.now();
    const prevCombo = pokeComboRef.current;
    const count = now - prevCombo.lastAt <= POKE_COMBO_WINDOW_MS ? prevCombo.count + 1 : 1;
    pokeComboRef.current = { count, lastAt: now };

    if (character === 'femme') {
      if (count === 4) {
        runTalkStep(
          {
            text: 'Eh, jangan dicolek terus dong... antrean Wazuh-nya masih nungguin tuh!',
            sprite: 'idle_pout',
          },
          spriteMap,
          () => scheduleNextChoreo(character, mode, lines, spriteMap, 1),
        );
        return;
      }
      if (count >= 5) {
        pokeComboRef.current = { count: 0, lastAt: now };
        runTalkStep(
          {
            text: 'Splat... ampun, aku meleleh nih kebanyakan dicolek terus~',
            sprite: 'poke_splat',
          },
          spriteMap,
          () => scheduleNextChoreo(character, mode, lines, spriteMap, 1),
        );
        return;
      }
    }

    const pool = POKE_POOL[character];
    const picked = pool[drawFromPokeBag(character, pool.length)];

    if (picked.silent) {
      runSilentStep(picked.sprite, 2600, spriteMap, () => {
        scheduleNextChoreo(character, mode, lines, spriteMap, 1);
      });
      return;
    }

    if (picked.chainNext) {
      const followUp = picked.chainNext;
      runTalkStep({ text: picked.text, sprite: picked.sprite }, spriteMap, () => {
        runTalkStep({ text: followUp.text, sprite: followUp.sprite }, spriteMap, () => {
          scheduleNextChoreo(character, mode, lines, spriteMap, 1);
        });
      });
      return;
    }

    runTalkStep({ text: picked.text, sprite: picked.sprite }, spriteMap, () => {
      scheduleNextChoreo(character, mode, lines, spriteMap, 1);
    });
  };

  const handleSwitchCharacter = () => {
    const next: CharacterId = character === 'tera' ? 'femme' : 'tera';
    justSwitchedRef.current = true;
    pokeComboRef.current = { count: 0, lastAt: 0 };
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
              style={expandedWidth && character === 'femme' ? { width: `${expandedWidth}px` } : undefined}
              className="relative shrink-0 mx-auto sm:mx-0 w-[168px] max-w-full h-[252px] rounded-xl bg-[var(--mascot-bezel)] overflow-hidden flex flex-col shadow-xs transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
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
                      className={`transition-opacity duration-300 ease-in-out pointer-events-none select-none ${spriteFrameCls} ${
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
                  className={`relative z-20 transition-[opacity,transform] duration-300 ease-in-out select-none ${spriteFrameCls} ${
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
                  {isSilent ? (
                    <span className="text-xs font-mono-tabular tracking-[0.3em] text-[var(--muted)] opacity-50 select-none">
                      •••
                    </span>
                  ) : (
                    <span>
                      {displayedText}
                      {isTyping && <span className="typing-cursor" />}
                    </span>
                  )}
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
