// lib/stage-colors.ts
// 画面だけで使うステージの色（決まり design-rules 12/26、12/28 オーナー決定）。
// lib/hex-stage.ts は定期処理からも読まれる（変えると軽い配置にならない）ので、色はここに分けた。
// lib/hex-stage.ts に残る古い STAGE_BG_COLORS・STAGE_BORDER_COLORS は画面から読まない（試験で止める）。次の FULL の配置で消す。

// 線・枠の色（案 E、中くらいの濃さ、オーナー 12/31）。白との比 3.4 以上なので字には使わない（字は STAGE_CHIP_COLORS か STAGE_INK）。
// globals.css の --stage-N と同じ値。#RRGGBB（後ろに透明度の 2 桁を足す所がある）
export const STAGE_BORDER_COLORS: Record<number, string> = {
  1: '#C24A42',
  2: '#A98521',
  3: '#4E92B4',
  4: '#2F6DB0',
  5: '#707070',
  6: '#BE6390',
}

// チップ・帯・凡例の地と字（案 D、オーナー 12/31、字と地の比 4.5 以上）。globals.css の --color-stage-N-bg / -text と同じ値
export const STAGE_CHIP_COLORS: Record<number, { bg: string; text: string }> = {
  1: { bg: '#C24A42', text: '#FFFFFF' },
  2: { bg: '#F4D3A6', text: '#5A3410' },
  3: { bg: '#AECBEA', text: '#0D2F66' },
  4: { bg: '#2F6DB0', text: '#FFFFFF' },
  5: { bg: '#CDD4DD', text: '#2B3542' },
  6: { bg: '#F2B0B4', text: '#5C1010' },
}

// 薄い色: 濃い色を白に 16% 重ねた色（決まりの濃淡の帯の薄い側）。濃い色の字・枠と組む背景
export const STAGE_BG_COLORS: Record<number, string> = {
  1: '#F6DDDD',
  2: '#F8E9DB',
  3: '#E0EBF7',
  4: '#DAE6F5',
  5: '#E6E8EC',
  6: '#F8E3E6',
}

// 薄い色の上の小さな字（コントラスト 4.5 以上）。1・4 は濃い色を 0.89 倍に暗くした色、ほかは数字チップの字の色
export const STAGE_INK: Record<number, string> = {
  1: '#B02424',
  2: '#5A3410',
  3: '#0D2F66',
  4: '#135AAB',
  5: '#2B3542',
  6: '#5C1010',
}

// 遷移の向きの色（⑤-33、12/30 オーナー: 改善は赤・悪化は青。個別銘柄の遷移の札と同じ組）。今ある色だけを使う
// rgb は 'R, G, B'（透明度を付けて使う）。改善＝ステージ 1 の濃い色、大幅改善＝--color-price-up-strong、
// 悪化＝ステージ 4 の濃い色、大幅悪化＝--color-price-down-strong。据置・不明は lib/hex-stage.ts の灰色のまま
export const TRANSITION_DIRECTION_COLORS = {
  improve: { rgb: '198, 40, 40', text: 'var(--color-price-up-mid)' },
  jump_improve: { rgb: '121, 0, 0', text: 'var(--color-price-up-mid)' },
  deteriorate: { rgb: '21, 101, 192', text: 'var(--color-price-down-mid)' },
  jump_deteriorate: { rgb: '0, 51, 110', text: 'var(--color-price-down-mid)' },
} as const
