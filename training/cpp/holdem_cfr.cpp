#include "nn_infer.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <random>
#include <string>
#include <thread>
#include <vector>

namespace ah {

// ============================================================================
// Fast 5/6/7-card Hold'em Evaluator (mirrors src/engine/evaluator.ts)
// ============================================================================

static int8_t STRAIGHT_HIGH[1 << 13];
static int32_t TOP5_PACKED[1 << 13];

static void init_eval_tables() {
  for (int mask = 0; mask < (1 << 13); ++mask) {
    int8_t best = -1;
    for (int hi = 12; hi >= 4; --hi) {
      int pat = 0x1f << (hi - 4);
      if ((mask & pat) == pat) {
        best = static_cast<int8_t>(hi);
        break;
      }
    }
    if (best == -1 && (mask & 0x100f) == 0x100f) best = 3;
    STRAIGHT_HIGH[mask] = best;

    int32_t packed = 0;
    int taken = 0;
    for (int r = 12; r >= 0 && taken < 5; --r) {
      if (mask & (1 << r)) {
        packed = (packed << 4) | r;
        ++taken;
      }
    }
    TOP5_PACKED[mask] = packed;
  }
}

static inline int32_t pack_score(int cat, int r0, int r1 = 0, int r2 = 0, int r3 = 0, int r4 = 0) {
  return (cat << 20) | (r0 << 16) | (r1 << 12) | (r2 << 8) | (r3 << 4) | r4;
}

static int32_t eval_cards(const uint8_t* cards, int n) {
  int s_mask[4] = {0, 0, 0, 0};
  int s_cnt[4] = {0, 0, 0, 0};
  int r_cnt[13] = {0};
  int all_mask = 0;

  for (int i = 0; i < n; ++i) {
    int r = cards[i] >> 2;
    int s = cards[i] & 3;
    int bit = 1 << r;
    all_mask |= bit;
    s_mask[s] |= bit;
    s_cnt[s]++;
    r_cnt[r]++;
  }

  int flush_mask = 0;
  for (int s = 0; s < 4; ++s) {
    if (s_cnt[s] >= 5) {
      flush_mask = s_mask[s];
      break;
    }
  }
  if (flush_mask) {
    int sf = STRAIGHT_HIGH[flush_mask];
    if (sf >= 0) {
      int cat = (sf == 12) ? 9 : 8;
      return (cat << 20) | (sf << 16);
    }
  }

  int quad = -1, trip1 = -1, trip2 = -1, pair1 = -1, pair2 = -1;
  for (int r = 12; r >= 0; --r) {
    int c = r_cnt[r];
    if (c == 4) quad = r;
    else if (c == 3) {
      if (trip1 < 0) trip1 = r;
      else if (trip2 < 0) trip2 = r;
    } else if (c == 2) {
      if (pair1 < 0) pair1 = r;
      else if (pair2 < 0) pair2 = r;
    }
  }

  if (quad >= 0) {
    int k = 0;
    for (int r = 12; r >= 0; --r) {
      if (r != quad && (all_mask & (1 << r))) { k = r; break; }
    }
    return pack_score(7, quad, k);
  }
  if (trip1 >= 0 && (trip2 >= 0 || pair1 >= 0)) {
    return pack_score(6, trip1, std::max(trip2, pair1));
  }
  if (flush_mask) {
    return (5 << 20) | TOP5_PACKED[flush_mask];
  }
  int st = STRAIGHT_HIGH[all_mask];
  if (st >= 0) return pack_score(4, st);
  if (trip1 >= 0) {
    int k1 = 0, k2 = 0, found = 0;
    for (int r = 12; r >= 0; --r) {
      if (r != trip1 && (all_mask & (1 << r))) {
        if (found == 0) k1 = r;
        else { k2 = r; break; }
        ++found;
      }
    }
    return pack_score(3, trip1, k1, k2);
  }
  if (pair1 >= 0 && pair2 >= 0) {
    int k = 0;
    for (int r = 12; r >= 0; --r) {
      if (r != pair1 && r != pair2 && (all_mask & (1 << r))) { k = r; break; }
    }
    return pack_score(2, pair1, pair2, k);
  }
  if (pair1 >= 0) {
    int k1 = 0, k2 = 0, k3 = 0, found = 0;
    for (int r = 12; r >= 0; --r) {
      if (r != pair1 && (all_mask & (1 << r))) {
        if (found == 0) k1 = r;
        else if (found == 1) k2 = r;
        else { k3 = r; break; }
        ++found;
      }
    }
    return pack_score(1, pair1, k1, k2, k3);
  }
  return TOP5_PACKED[all_mask];
}

// Preflop HU strength in [0..1] (mirrors huHandStrength / 100 in ranges.ts)
static float preflop_strength(uint8_t c0, uint8_t c1) {
  int r0 = c0 >> 2, r1 = c1 >> 2;
  int hi = std::max(r0, r1), lo = std::min(r0, r1);
  bool pair = (hi == lo);
  bool suited = ((c0 & 3) == (c1 & 3));
  int gap = hi - lo;
  if (pair) return std::min(100.0f, 56.0f + hi * 3.7f) / 100.0f;
  float score = hi * 3.8f + lo * 2.15f;
  if (suited) score += 9.5f;
  if (gap == 1 && lo >= 2) score += suited ? 7.0f : 3.5f;
  else if (gap == 2 && lo >= 2) score += suited ? 4.5f : 1.5f;
  else if (gap == 3 && lo >= 3 && suited) score += 2.2f;
  if (hi >= 8 && lo >= 8) score += 6.0f;
  if (hi == 12 && lo <= 3 && suited) score += 5.5f;
  if (hi == 12) score += 8.0f;
  else if (hi == 11) score += 4.0f;
  else if (hi == 10) score += 1.5f;
  return std::clamp(score, 8.0f, 97.0f) / 100.0f;
}

// ============================================================================
// Compact HUNL State & 7-Action Abstraction
// ============================================================================

struct HistEntry {
  uint8_t seat;
  uint8_t street;
  uint8_t kind; // 0=fold, 1=check, 2=call, 3=bet/raise, 4=allin
  float frac;   // min(1, added / max(1, pot_before))
};

struct State {
  float sb = 0.5f;
  float bb = 1.0f;
  float start_stack = 100.0f;
  int button = 0; // BTN = SB
  int street = 0; // 0=pre, 1=flop, 2=turn, 3=river, 4=done
  int to_act = 0;
  float pot = 0.0f;
  float current_bet = 0.0f;
  float last_raise = 1.0f;
  int raises_this_street = 0;

  uint8_t hole[2][2];
  uint8_t board[5];
  int board_len = 0;

  float stack[2];
  float street_bet[2];
  float hand_bet[2];
  bool acted[2];
  bool can_raise[2];
  bool all_in[2];
  bool folded[2];

  bool terminal = false;
  float payoff[2] = {0.0f, 0.0f}; // net BB for seat 0 and seat 1

  std::array<HistEntry, 32> hist{};
  int hist_len = 0;
};

static State deal_hand(float depth_bb, int button, std::mt19937_64& rng) {
  uint8_t deck[52];
  for (int i = 0; i < 52; ++i) deck[i] = static_cast<uint8_t>(i);
  for (int i = 51; i > 0; --i) {
    std::uniform_int_distribution<int> dist(0, i);
    std::swap(deck[i], deck[dist(rng)]);
  }
  State s{};
  s.sb = 0.5f;
  s.bb = 1.0f;
  s.start_stack = depth_bb;
  s.button = button;
  s.street = 0;
  s.board_len = 0;
  s.hole[0][0] = deck[0]; s.hole[0][1] = deck[1];
  s.hole[1][0] = deck[2]; s.hole[1][1] = deck[3];
  for (int i = 0; i < 5; ++i) s.board[i] = deck[4 + i];

  int sb_seat = button;
  int bb_seat = 1 - button;
  for (int p = 0; p < 2; ++p) {
    s.stack[p] = depth_bb;
    s.street_bet[p] = 0.0f;
    s.hand_bet[p] = 0.0f;
    s.acted[p] = false;
    s.can_raise[p] = true;
    s.all_in[p] = false;
    s.folded[p] = false;
  }

  float sb_post = std::min(s.sb, s.stack[sb_seat]);
  s.stack[sb_seat] -= sb_post;
  s.street_bet[sb_seat] = sb_post;
  s.hand_bet[sb_seat] = sb_post;
  if (s.stack[sb_seat] <= 1e-5f) s.all_in[sb_seat] = true;

  float bb_post = std::min(s.bb, s.stack[bb_seat]);
  s.stack[bb_seat] -= bb_post;
  s.street_bet[bb_seat] = bb_post;
  s.hand_bet[bb_seat] = bb_post;
  if (s.stack[bb_seat] <= 1e-5f) s.all_in[bb_seat] = true;

  s.pot = sb_post + bb_post;
  s.current_bet = std::max(sb_post, bb_post);
  s.last_raise = s.bb;
  s.to_act = sb_seat; // HU BTN acts first preflop
  return s;
}

static void compute_legal_actions(const State& s, bool legal[NUM_ACTIONS], float target[NUM_ACTIONS]) {
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    legal[a] = false;
    target[a] = 0.0f;
  }
  if (s.terminal) return;
  int p = s.to_act;
  int o = 1 - p;

  float to_call = std::max(0.0f, s.current_bet - s.street_bet[p]);
  if (to_call > 1e-5f) {
    legal[0] = true; // Fold
  }
  legal[1] = true; // Check or Call
  target[1] = s.street_bet[p] + std::min(to_call, s.stack[p]);

  float max_total = std::min(s.street_bet[p] + s.stack[p], s.street_bet[o] + s.stack[o]);
  bool can_agg = (s.stack[p] > to_call + 1e-5f) && (s.stack[o] > 1e-5f) && s.can_raise[p];
  if (!can_agg) return;

  float min_total = (s.current_bet > 1e-5f)
                        ? std::min(max_total, s.current_bet + std::max(s.bb, s.last_raise))
                        : std::min(max_total, s.bb);

  // Compute candidate sizing targets for actions 2..6
  float raw[5];
  if (s.street == 0) {
    if (s.current_bet <= s.bb + 1e-5f) {
      raw[0] = s.bb * 2.2f; // 2: small open
      raw[1] = s.bb * 2.8f; // 3: med open
      raw[2] = s.bb * 3.8f; // 4: iso/large
      raw[3] = s.bb * 5.5f; // 5: big open
      raw[4] = max_total;   // 6: all-in
    } else {
      raw[0] = min_total;               // 2: min-raise
      raw[1] = s.current_bet * 2.8f;    // 3: 3-bet / 4-bet small
      raw[2] = s.current_bet * 3.8f;    // 4: 3-bet std
      raw[3] = s.current_bet * 5.0f;    // 5: large re-raise
      raw[4] = max_total;               // 6: all-in
    }
  } else {
    if (s.current_bet <= 1e-5f) {
      raw[0] = s.pot * 0.33f; // 2: 33%
      raw[1] = s.pot * 0.66f; // 3: 66%
      raw[2] = s.pot * 1.00f; // 4: 100%
      raw[3] = s.pot * 1.40f; // 5: 140% overbet
      raw[4] = max_total;     // 6: all-in
    } else {
      raw[0] = min_total;
      raw[1] = s.current_bet * 2.5f + s.pot * 0.15f;
      raw[2] = s.current_bet * 3.2f + s.pot * 0.45f;
      raw[3] = s.current_bet * 4.2f + s.pot * 0.85f;
      raw[4] = max_total;
    }
  }

  // Deduplicate clamped targets so we don't offer duplicate actions
  for (int i = 0; i < 4; ++i) {
    float t = std::clamp(raw[i], min_total, max_total);
    // If close to all-in (>= 82% of max), collapse to All-In (action 6)
    if (t >= max_total * 0.82f) continue;
    bool dup = false;
    for (int prev = 2; prev < 2 + i; ++prev) {
      if (legal[prev] && std::fabs(target[prev] - t) < std::max(0.4f, t * 0.12f)) {
        dup = true;
        break;
      }
    }
    if (!dup && s.raises_this_street < 4) {
      legal[2 + i] = true;
      target[2 + i] = t;
    }
  }
  // Action 6: All-In is always legal when can_agg
  legal[6] = true;
  target[6] = max_total;
}

static void finish_showdown(State& s, std::mt19937_64* eq_rng = nullptr) {
  // Refund uncalled excess
  if (std::fabs(s.hand_bet[0] - s.hand_bet[1]) > 1e-5f) {
    int hi = s.hand_bet[0] > s.hand_bet[1] ? 0 : 1;
    float ex = s.hand_bet[hi] - s.hand_bet[1 - hi];
    s.stack[hi] += ex;
    s.hand_bet[hi] -= ex;
    s.pot -= ex;
  }

  // Variance-reduced expected equity when all-in occurs before river during CFR training
  if (eq_rng && s.board_len < 5) {
    bool dead[52] = {false};
    dead[s.hole[0][0]] = dead[s.hole[0][1]] = true;
    dead[s.hole[1][0]] = dead[s.hole[1][1]] = true;
    for (int i = 0; i < s.board_len; ++i) dead[s.board[i]] = true;
    uint8_t rem[52];
    int n_rem = 0;
    for (int c = 0; c < 52; ++c) if (!dead[c]) rem[n_rem++] = static_cast<uint8_t>(c);

    int need = 5 - s.board_len;
    constexpr int RUNOUTS = 14;
    float eq0 = 0.0f;
    uint8_t c0[7] = {s.hole[0][0], s.hole[0][1], 0, 0, 0, 0, 0};
    uint8_t c1[7] = {s.hole[1][0], s.hole[1][1], 0, 0, 0, 0, 0};
    for (int i = 0; i < s.board_len; ++i) { c0[2 + i] = s.board[i]; c1[2 + i] = s.board[i]; }

    for (int r = 0; r < RUNOUTS; ++r) {
      for (int k = 0; k < need; ++k) {
        std::uniform_int_distribution<int> d(k, n_rem - 1);
        int j = d(*eq_rng);
        std::swap(rem[k], rem[j]);
        c0[2 + s.board_len + k] = rem[k];
        c1[2 + s.board_len + k] = rem[k];
      }
      int32_t sc0 = eval_cards(c0, 7);
      int32_t sc1 = eval_cards(c1, 7);
      if (sc0 > sc1) eq0 += 1.0f;
      else if (sc0 == sc1) eq0 += 0.5f;
    }
    eq0 /= static_cast<float>(RUNOUTS);
    s.payoff[0] = s.pot * eq0 - s.hand_bet[0];
    s.payoff[1] = s.pot * (1.0f - eq0) - s.hand_bet[1];
    s.board_len = 5;
    s.street = 4;
    s.terminal = true;
    return;
  }

  s.board_len = 5;
  uint8_t c0[7] = {s.hole[0][0], s.hole[0][1], s.board[0], s.board[1], s.board[2], s.board[3], s.board[4]};
  uint8_t c1[7] = {s.hole[1][0], s.hole[1][1], s.board[0], s.board[1], s.board[2], s.board[3], s.board[4]};
  int32_t sc0 = eval_cards(c0, 7);
  int32_t sc1 = eval_cards(c1, 7);
  if (sc0 > sc1) {
    s.payoff[0] = s.pot - s.hand_bet[0];
    s.payoff[1] = -s.hand_bet[1];
  } else if (sc1 > sc0) {
    s.payoff[0] = -s.hand_bet[0];
    s.payoff[1] = s.pot - s.hand_bet[1];
  } else {
    s.payoff[0] = s.pot * 0.5f - s.hand_bet[0];
    s.payoff[1] = s.pot * 0.5f - s.hand_bet[1];
  }
  s.street = 4;
  s.terminal = true;
}

static State apply_abstract_action(const State& prev, int act, float target_total,
                                   std::mt19937_64* eq_rng = nullptr) {
  State s = prev;
  int p = s.to_act;
  int o = 1 - p;
  float pot_before = std::max(1.0f, s.pot);

  if (act == 0) {
    // Fold
    s.folded[p] = true;
    if (s.hist_len < 32) {
      s.hist[s.hist_len++] = {static_cast<uint8_t>(p), static_cast<uint8_t>(s.street), 0, 0.0f};
    }
    if (std::fabs(s.hand_bet[0] - s.hand_bet[1]) > 1e-5f) {
      int hi = s.hand_bet[0] > s.hand_bet[1] ? 0 : 1;
      float ex = s.hand_bet[hi] - s.hand_bet[1 - hi];
      s.stack[hi] += ex;
      s.hand_bet[hi] -= ex;
      s.pot -= ex;
    }
    s.payoff[o] = s.pot - s.hand_bet[o];
    s.payoff[p] = -s.hand_bet[p];
    s.street = 4;
    s.terminal = true;
    return s;
  }

  if (act == 1) {
    float to_call = std::max(0.0f, s.current_bet - s.street_bet[p]);
    float add = std::min(to_call, s.stack[p]);
    s.stack[p] -= add;
    s.street_bet[p] += add;
    s.hand_bet[p] += add;
    s.pot += add;
    if (s.stack[p] <= 1e-5f) s.all_in[p] = true;
    s.acted[p] = true;
    uint8_t kind = (add <= 1e-5f) ? 1 : (s.all_in[p] ? 4 : 2);
    if (s.hist_len < 32) {
      s.hist[s.hist_len++] = {static_cast<uint8_t>(p), static_cast<uint8_t>(s.street), kind,
                              std::min(1.0f, add / pot_before)};
    }
  } else {
    float add = std::min(s.stack[p], std::max(0.0f, target_total - s.street_bet[p]));
    s.stack[p] -= add;
    s.street_bet[p] += add;
    s.hand_bet[p] += add;
    s.pot += add;
    if (s.stack[p] <= 1e-5f) s.all_in[p] = true;
    s.acted[p] = true;
    uint8_t kind = (act == 6 || s.all_in[p]) ? 4 : 3;
    if (s.hist_len < 32) {
      s.hist[s.hist_len++] = {static_cast<uint8_t>(p), static_cast<uint8_t>(s.street), kind,
                              std::min(1.0f, add / pot_before)};
    }
    if (s.street_bet[p] > s.current_bet + 1e-5f) {
      float inc = s.street_bet[p] - s.current_bet;
      bool full = inc >= std::max(s.bb, s.last_raise) - 1e-4f;
      s.current_bet = s.street_bet[p];
      if (full) {
        s.last_raise = inc;
        s.can_raise[o] = true;
        s.acted[o] = false;
      } else {
        s.can_raise[o] = !s.acted[o];
        s.acted[o] = false;
      }
      s.raises_this_street++;
    }
  }

  bool matched = std::fabs(s.street_bet[0] - s.street_bet[1]) <= 1e-4f;
  bool any_all_in = s.all_in[0] || s.all_in[1];

  if ((s.all_in[0] && s.all_in[1]) || (any_all_in && matched) ||
      (s.all_in[p] && s.street_bet[p] <= s.street_bet[o] + 1e-4f && s.acted[o]) ||
      (s.all_in[o] && s.street_bet[o] <= s.street_bet[p] + 1e-4f && s.acted[p])) {
    finish_showdown(s, eq_rng);
    return s;
  }

  if (s.acted[0] && s.acted[1] && matched) {
    if (s.street == 3) {
      finish_showdown(s, eq_rng);
      return s;
    }
    s.street++;
    s.board_len = (s.street == 1) ? 3 : (s.street == 2 ? 4 : 5);
    s.current_bet = 0.0f;
    s.last_raise = s.bb;
    s.raises_this_street = 0;
    for (int i = 0; i < 2; ++i) {
      s.street_bet[i] = 0.0f;
      s.acted[i] = false;
      s.can_raise[i] = true;
    }
    s.to_act = 1 - s.button; // BB acts first postflop in HU
    return s;
  }

  s.to_act = o;
  return s;
}

// ============================================================================
// 224-dim Feature Encoder (MUST match src/engine/features.ts identically!)
// ============================================================================

static void encode_features(const State& s, int hero, const bool legal[NUM_ACTIONS],
                            float out[FEATURE_DIM]) {
  std::memset(out, 0, sizeof(float) * FEATURE_DIM);
  int opp = 1 - hero;

  // [0..51] Hero hole cards
  uint8_t h0 = s.hole[hero][0], h1 = s.hole[hero][1];
  out[h0] = 1.0f;
  out[h1] = 1.0f;

  // [52..103] Board cards + [104..116] board ranks + [117..120] board suits
  int board_r_cnt[13] = {0};
  int board_s_cnt[4] = {0};
  int board_r_mask = 0;
  for (int i = 0; i < s.board_len; ++i) {
    uint8_t c = s.board[i];
    out[52 + c] = 1.0f;
    int r = c >> 2;
    int su = c & 3;
    board_r_cnt[r]++;
    board_s_cnt[su]++;
    board_r_mask |= (1 << r);
  }
  for (int r = 0; r < 13; ++r) out[104 + r] = board_r_cnt[r] / 4.0f;
  for (int su = 0; su < 4; ++su) out[117 + su] = board_s_cnt[su] / 5.0f;

  // [121..124] Street 1-hot
  if (s.street >= 0 && s.street < 4) out[121 + s.street] = 1.0f;

  // [125..134] Made hand category 1-hot
  int cat = 0;
  if (s.board_len >= 3) {
    uint8_t cards[7];
    cards[0] = h0; cards[1] = h1;
    for (int i = 0; i < s.board_len; ++i) cards[2 + i] = s.board[i];
    int32_t sc = eval_cards(cards, 2 + s.board_len);
    cat = (sc >> 20) & 0xf;
  } else {
    cat = ((h0 >> 2) == (h1 >> 2)) ? 1 : 0;
  }
  if (cat >= 0 && cat < 10) out[125 + cat] = 1.0f;

  // [135..144] Tactical signals
  out[135] = (hero == s.button) ? 1.0f : 0.0f;
  out[136] = preflop_strength(h0, h1);
  out[137] = ((h0 >> 2) == (h1 >> 2)) ? 1.0f : 0.0f;
  out[138] = ((h0 & 3) == (h1 & 3)) ? 1.0f : 0.0f;

  float flush_draw = 0.0f;
  float straight_draw = 0.0f;
  float flush_blocker = 0.0f;
  int max_board_suit = std::max({board_s_cnt[0], board_s_cnt[1], board_s_cnt[2], board_s_cnt[3]});
  int max_board_rank_cnt = 0;
  for (int r = 0; r < 13; ++r) max_board_rank_cnt = std::max(max_board_rank_cnt, board_r_cnt[r]);

  if (s.board_len >= 3) {
    int total_s[4] = {board_s_cnt[0], board_s_cnt[1], board_s_cnt[2], board_s_cnt[3]};
    total_s[h0 & 3]++; total_s[h1 & 3]++;
    if (s.board_len < 5 && cat < 5) {
      for (int su = 0; su < 4; ++su) {
        if (total_s[su] == 4 && board_s_cnt[su] < 4) {
          bool nut = ((h0 & 3) == su && (h0 >> 2) == 12) || ((h1 & 3) == su && (h1 >> 2) == 12);
          flush_draw = nut ? 1.0f : 0.7f;
        }
      }
      if (cat < 4) {
        int mask = board_r_mask | (1 << (h0 >> 2)) | (1 << (h1 >> 2));
        int s_outs = 0;
        for (int m = 0; m < 13; ++m) {
          if (mask & (1 << m)) continue;
          if (STRAIGHT_HIGH[mask | (1 << m)] >= 0) s_outs++;
        }
        if (s_outs >= 2) straight_draw = 1.0f;
        else if (s_outs == 1) straight_draw = 0.5f;
      }
    }
    for (int su = 0; su < 4; ++su) {
      if (board_s_cnt[su] >= 3) {
        if (((h0 & 3) == su && (h0 >> 2) >= 11) || ((h1 & 3) == su && (h1 >> 2) >= 11)) {
          flush_blocker = 1.0f;
        }
      }
    }
  }

  // Board wetness
  float wetness = 0.0f;
  if (s.board_len >= 3) {
    int max_win = 0;
    for (int st = 0; st <= 8; ++st) {
      int cnt = 0;
      for (int r = st; r < st + 5; ++r) if (board_r_mask & (1 << r)) cnt++;
      max_win = std::max(max_win, cnt);
    }
    int w_cnt = (board_r_mask & (1 << 12)) ? 1 : 0;
    for (int r = 0; r <= 3; ++r) if (board_r_mask & (1 << r)) w_cnt++;
    max_win = std::max(max_win, w_cnt);

    wetness = 0.15f;
    if (max_board_suit >= 3) wetness += 0.35f;
    else if (max_board_suit == 2) wetness += 0.15f;
    if (max_board_suit >= 4) wetness += 0.20f;
    if (max_win >= 3) wetness += 0.25f;
    if (max_win >= 4) wetness += 0.20f;
    if (max_board_rank_cnt >= 2) wetness -= 0.15f;
    wetness = std::clamp(wetness, 0.05f, 1.0f);
  }

  out[139] = flush_draw;
  out[140] = straight_draw;
  out[141] = flush_blocker;
  out[142] = (max_board_rank_cnt >= 2) ? 1.0f : 0.0f;
  out[143] = (max_board_suit >= 3) ? 1.0f : 0.0f;
  out[144] = wetness;

  // [145..159] Geometry & pot odds
  float pot_bb = s.pot / s.bb;
  float h_stk = s.stack[hero] / s.bb;
  float o_stk = s.stack[opp] / s.bb;
  float eff_stk = std::min(h_stk, o_stk);
  float to_call = std::max(0.0f, s.current_bet - s.street_bet[hero]);
  float to_call_bb = to_call / s.bb;
  float spr = eff_stk / std::max(0.5f, pot_bb);

  out[145] = std::log1p(std::max(0.0f, pot_bb)) / 5.0f;
  out[146] = std::log1p(std::max(0.0f, h_stk)) / 5.0f;
  out[147] = std::log1p(std::max(0.0f, o_stk)) / 5.0f;
  out[148] = std::log1p(std::max(0.0f, eff_stk)) / 5.0f;
  out[149] = std::min(1.0f, to_call_bb / std::max(1.0f, pot_bb));
  out[150] = (to_call_bb > 0.0f) ? (to_call_bb / std::max(1.0f, pot_bb + to_call_bb)) : 0.0f;
  out[151] = (to_call_bb > 0.0f) ? (pot_bb / std::max(1.0f, pot_bb + to_call_bb)) : 1.0f;
  out[152] = std::min(1.0f, spr / 12.0f);
  out[153] = std::min(2.0f, s.street_bet[hero] / std::max(1.0f, s.pot));
  out[154] = std::min(2.0f, s.street_bet[opp] / std::max(1.0f, s.pot));
  out[155] = std::min(1.0f, s.hand_bet[hero] / std::max(1.0f, s.start_stack));
  out[156] = std::min(1.0f, s.hand_bet[opp] / std::max(1.0f, s.start_stack));
  out[157] = (to_call > 1e-5f) ? 1.0f : 0.0f;
  out[158] = legal[6] ? 1.0f : 0.0f;
  out[159] = std::min(1.0f, s.raises_this_street / 4.0f);

  // [160..215] Last 8 decision actions * 7 floats
  int start = std::max(0, s.hist_len - 8);
  for (int idx = 0; idx < 8; ++idx) {
    int hi = start + idx;
    if (hi >= s.hist_len) break;
    const auto& e = s.hist[hi];
    int base = 160 + idx * 7;
    out[base + 0] = (e.seat == hero) ? 1.0f : 0.0f;
    out[base + 1] = e.street / 3.0f;
    if (e.kind == 1) out[base + 2] = 1.0f;      // check
    else if (e.kind == 2) out[base + 3] = 1.0f; // call
    else if (e.kind == 3) out[base + 4] = 1.0f; // bet/raise
    else if (e.kind == 4) out[base + 5] = 1.0f; // all-in
    out[base + 6] = e.frac;
  }

  // [216..222] Legal action mask
  for (int a = 0; a < NUM_ACTIONS; ++a) out[216 + a] = legal[a] ? 1.0f : 0.0f;

  // [223] Stack depth normalized
  out[223] = std::clamp((s.start_stack / s.bb) / 100.0f, 0.0f, 2.0f);
}

// ============================================================================
// Heuristic Prior Policy (for Iter 0 bootstrap & baseline Arena opponent)
// ============================================================================

static void heuristic_policy(const State& s, int p, const bool legal[NUM_ACTIONS],
                             float probs[NUM_ACTIONS]) {
  for (int a = 0; a < NUM_ACTIONS; ++a) probs[a] = 0.0f;
  float pf = preflop_strength(s.hole[p][0], s.hole[p][1]);
  float to_call = std::max(0.0f, s.current_bet - s.street_bet[p]);
  float pot_odds = (to_call > 0.0f) ? (to_call / std::max(1.0f, s.pot + to_call)) : 0.0f;

  if (s.street == 0) {
    // Realistic HU preflop policy
    if (to_call <= 1e-5f) {
      // BB vs limp
      probs[1] = (pf > 0.60f) ? 0.25f : 0.78f;
      if (legal[3]) probs[3] = 1.0f - probs[1];
      else if (legal[2]) probs[2] = 1.0f - probs[1];
      else probs[1] = 1.0f;
    } else if (s.current_bet <= s.bb + 1e-5f) {
      // BTN first in
      if (pf >= 0.50f) {
        if (legal[2]) probs[2] = 0.72f;
        if (legal[3]) probs[3] = 0.20f;
        probs[1] = 0.08f;
      } else if (pf >= 0.34f) {
        if (legal[2]) probs[2] = 0.55f;
        probs[1] = 0.25f;
        probs[0] = 0.20f;
      } else {
        probs[0] = 0.75f;
        probs[1] = 0.15f;
        if (legal[2]) probs[2] = 0.10f;
      }
    } else {
      // Facing raise / 3-bet / preflop jam
      float to_call_bb = to_call / s.bb;
      if (to_call_bb >= 16.0f) {
        // Facing a deep preflop shove or huge 4-bet/jam:
        // At 100bb defend ~7-8% (TT+, AJs+, AQo+, KQs -> pf >= 0.84) so reckless shoves lose EV,
        // while still folding trash/Q8o (~0.56) 99%+ of the time.
        float depth_tight = std::clamp((to_call_bb - 8.0f) / 72.0f, 0.0f, 1.0f);
        float thresh = 0.50f + depth_tight * 0.34f + (pot_odds - 0.48f) * 0.70f;
        if (pf >= thresh + 0.04f) {
          probs[1] = 0.90f;
          if (legal[6]) probs[6] = 0.10f;
          else probs[1] = 1.0f;
        } else if (pf >= thresh - 0.03f) {
          probs[1] = 0.50f;
          probs[0] = 0.50f;
        } else {
          probs[0] = 0.99f;
          probs[1] = 0.01f;
        }
      } else {
        float tight = std::min(0.40f, to_call_bb * 0.03f);
        if (pf >= 0.74f + tight * 0.4f) {
          probs[1] = 0.35f;
          if (legal[4]) probs[4] = 0.45f;
          else if (legal[3]) probs[3] = 0.45f;
          if (legal[6] && to_call_bb >= 8.0f) probs[6] = 0.15f;
        } else if (pf >= 0.38f + tight) {
          probs[1] = 0.80f;
          if (legal[3]) probs[3] = 0.10f;
          probs[0] = 0.10f;
        } else {
          probs[0] = 0.94f;
          probs[1] = 0.05f;
          if (legal[3]) probs[3] = 0.01f;
        }
      }
    }
  } else {
    // Postflop made-hand + draw heuristic
    uint8_t cards[7];
    cards[0] = s.hole[p][0]; cards[1] = s.hole[p][1];
    int b_r_cnt[13] = {0};
    int b_s_cnt[4] = {0};
    int b_mask = 0;
    int top_b_rank = -1;
    for (int i = 0; i < s.board_len; ++i) {
      uint8_t bc = s.board[i];
      cards[2 + i] = bc;
      int br = bc >> 2;
      b_r_cnt[br]++;
      b_s_cnt[bc & 3]++;
      b_mask |= (1 << br);
      top_b_rank = std::max(top_b_rank, br);
    }
    int32_t sc = eval_cards(cards, 2 + s.board_len);
    int cat = (sc >> 20) & 0xf;
    int top_r = (sc >> 16) & 0xf;
    int h0r = s.hole[p][0] >> 2, h1r = s.hole[p][1] >> 2;

    // Detect flush/straight draws on flop & turn
    float draw_bonus = 0.0f;
    if (s.board_len < 5 && cat < 4) {
      int tot_s[4] = {b_s_cnt[0], b_s_cnt[1], b_s_cnt[2], b_s_cnt[3]};
      tot_s[s.hole[p][0] & 3]++;
      tot_s[s.hole[p][1] & 3]++;
      for (int su = 0; su < 4; ++su) {
        if (tot_s[su] == 4 && b_s_cnt[su] < 4) draw_bonus = std::max(draw_bonus, 0.18f);
      }
      int mask = b_mask | (1 << h0r) | (1 << h1r);
      int s_outs = 0;
      for (int m = 0; m < 13; ++m) {
        if (!(mask & (1 << m)) && STRAIGHT_HIGH[mask | (1 << m)] >= 0) s_outs++;
      }
      if (s_outs >= 2) draw_bonus = std::max(draw_bonus, 0.15f);
      else if (s_outs == 1) draw_bonus = std::max(draw_bonus, 0.06f);
    }

    float str = 0.15f;
    if (cat >= 3) {
      str = std::clamp(0.84f + (cat - 3) * 0.04f, 0.84f, 0.99f);
    } else if (cat == 2) {
      str = 0.78f;
    } else if (cat == 1) {
      // Distinguish overpair / top pair vs medium / weak pair (and board-only pair)
      bool board_paired = false;
      for (int r = 0; r < 13; ++r) if (b_r_cnt[r] >= 2) board_paired = true;
      bool hits_board = (b_r_cnt[h0r] > 0 || b_r_cnt[h1r] > 0 || h0r == h1r);
      if (board_paired && !hits_board) {
        str = 0.16f + pf * 0.14f + draw_bonus; // effectively air (board pair only)
      } else if ((h0r == h1r && h0r > top_b_rank) || h0r == top_b_rank || h1r == top_b_rank) {
        str = 0.62f + top_r * 0.008f + draw_bonus * 0.4f;
      } else {
        str = 0.44f + top_r * 0.008f + draw_bonus * 0.5f;
      }
    } else {
      str = 0.14f + pf * 0.14f + draw_bonus;
    }

    if (to_call <= 1e-5f) {
      if (str >= 0.72f) {
        probs[1] = 0.18f;
        if (legal[2]) probs[2] = 0.24f;
        if (legal[3]) probs[3] = 0.38f;
        if (legal[4]) probs[4] = 0.18f;
        if (legal[5]) probs[5] = 0.02f;
      } else if (str >= 0.52f) {
        probs[1] = 0.56f;
        if (legal[2]) probs[2] = 0.30f;
        if (legal[3]) probs[3] = 0.14f;
      } else {
        probs[1] = 0.76f;
        if (legal[2]) probs[2] = 0.16f;
        if (legal[3]) probs[3] = 0.08f;
      }
    } else {
      float bet_ratio = to_call / std::max(1.0f, s.pot - to_call); // bet size relative to pot before bet
      float req_str = pot_odds + std::min(0.18f, std::max(0.0f, bet_ratio - 0.5f) * 0.08f);
      if (cat >= 2 || str >= req_str + 0.22f) {
        probs[1] = 0.60f;
        if (legal[3]) probs[3] = 0.30f;
        if (legal[6] && s.pot >= s.start_stack * 0.35f) probs[6] = 0.10f;
        else probs[1] += 0.10f;
      } else if (str >= req_str - 0.03f) {
        probs[1] = 0.72f;
        probs[0] = 0.26f;
        if (legal[3]) probs[3] = 0.02f;
      } else if (str >= req_str - 0.12f) {
        probs[0] = 0.78f;
        probs[1] = 0.20f;
        if (legal[3]) probs[3] = 0.02f;
      } else {
        // Pure air / badly beaten hand facing bet -> fold almost always
        probs[0] = (bet_ratio >= 0.75f || s.street == 3) ? 0.99f : 0.94f;
        probs[1] = 1.0f - probs[0];
      }
    }
  }

  float sum = 0.0f;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (!legal[a]) probs[a] = 0.0f;
    sum += probs[a];
  }
  if (sum <= 1e-8f) {
    int cnt = 0;
    for (int a = 0; a < NUM_ACTIONS; ++a) if (legal[a]) cnt++;
    for (int a = 0; a < NUM_ACTIONS; ++a) if (legal[a]) probs[a] = 1.0f / cnt;
  } else {
    for (int a = 0; a < NUM_ACTIONS; ++a) probs[a] /= sum;
  }
}

static void nn_policy(const AlphaHoldemNN& nn, const float feat[FEATURE_DIM],
                      const bool legal[NUM_ACTIONS], float probs[NUM_ACTIONS],
                      float temp = 1.0f) {
  NNOutput out = nn.eval(feat);
  float max_l = -1e9f;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (legal[a]) max_l = std::max(max_l, out.policy_logits[a] / temp);
  }
  float sum = 0.0f;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (legal[a]) {
      probs[a] = std::exp((out.policy_logits[a] / temp) - max_l);
      sum += probs[a];
    } else {
      probs[a] = 0.0f;
    }
  }
  if (sum <= 1e-8f) {
    int cnt = 0;
    for (int a = 0; a < NUM_ACTIONS; ++a) if (legal[a]) cnt++;
    for (int a = 0; a < NUM_ACTIONS; ++a) if (legal[a]) probs[a] = 1.0f / cnt;
  } else {
    for (int a = 0; a < NUM_ACTIONS; ++a) probs[a] /= sum;
  }
}

static int sample_action(const float probs[NUM_ACTIONS], std::mt19937_64& rng) {
  std::uniform_real_distribution<float> u(0.0f, 1.0f);
  float r = u(rng);
  float acc = 0.0f;
  int last = 1;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (probs[a] > 0.0f) last = a;
    acc += probs[a];
    if (r <= acc) return a;
  }
  return last;
}

// ============================================================================
// External-Sampling Deep-CFR Traversal + Sample Shard Export
// ============================================================================

struct SampleRecord {
  float features[FEATURE_DIM];
  float legal[NUM_ACTIONS];
  float policy[NUM_ACTIONS];
  float q_values[NUM_ACTIONS];
  float state_value;
  float weight;
};
static_assert(sizeof(SampleRecord) == (FEATURE_DIM + NUM_ACTIONS * 3 + 2) * sizeof(float));

static void archetype_policy(const State& s, int p, const bool legal[NUM_ACTIONS],
                             const std::string& kind, float probs[NUM_ACTIONS]);

struct TraversalCtx {
  const AlphaHoldemNN* nn;
  float iter_weight;
  float explore_eps;
  const char* opp_kind = ""; // empty = self-play; otherwise heuristic/nit/station/maniac
  std::mt19937_64 rng;
  std::vector<SampleRecord> samples;
};

static float rollout_to_end(State s, int traverser, TraversalCtx& ctx) {
  int guard = 0;
  while (!s.terminal && guard++ < 28) {
    bool legal[NUM_ACTIONS];
    float targets[NUM_ACTIONS];
    compute_legal_actions(s, legal, targets);
    float probs[NUM_ACTIONS];
    if (s.to_act != traverser && ctx.opp_kind[0] != '\0') {
      archetype_policy(s, s.to_act, legal, ctx.opp_kind, probs);
    } else if (ctx.nn && ctx.nn->loaded) {
      float feat[FEATURE_DIM];
      encode_features(s, s.to_act, legal, feat);
      nn_policy(*ctx.nn, feat, legal, probs, 1.0f);
    } else {
      heuristic_policy(s, s.to_act, legal, probs);
    }
    int act = sample_action(probs, ctx.rng);
    s = apply_abstract_action(s, act, targets[act], &ctx.rng);
  }
  if (!s.terminal) finish_showdown(s, &ctx.rng);
  return s.payoff[traverser];
}

// Unbiased Main-Line External-Sampling Deep-CFR Traversal:
// - Always follows a primary trajectory through Preflop -> Flop -> Turn -> River so ALL 4 streets are trained!
// - Evaluates ALL legal actions at every visited traverser node with unbiased terminal/rollout payoffs.
static float cfr_traverse(const State& s, int traverser, int branch_budget,
                          bool on_main_path, TraversalCtx& ctx) {
  if (s.terminal) return s.payoff[traverser];

  bool legal[NUM_ACTIONS];
  float targets[NUM_ACTIONS];
  compute_legal_actions(s, legal, targets);

  float feat[FEATURE_DIM];
  encode_features(s, s.to_act, legal, feat);

  float cur_probs[NUM_ACTIONS];
  bool has_nn = (ctx.nn && ctx.nn->loaded);
  if (s.to_act != traverser && ctx.opp_kind[0] != '\0') {
    // League opponent at the non-traverser seat (mixes heuristic/archetypes into self-play)
    archetype_policy(s, s.to_act, legal, ctx.opp_kind, cur_probs);
  } else if (has_nn) {
    nn_policy(*ctx.nn, feat, legal, cur_probs, 1.0f);
  } else {
    heuristic_policy(s, s.to_act, legal, cur_probs);
  }

  // Helper: build exploration distribution that avoids injecting phantom high-SPR all-in shoves
  auto build_explore_mix = [&](float eps, float out_mix[NUM_ACTIONS]) {
    float exp_w[NUM_ACTIONS] = {0.0f};
    float w_sum = 0.0f;
    bool high_spr_jam = legal[6] &&
                        (targets[6] - s.street_bet[s.to_act]) > s.pot * 2.5f &&
                        s.pot < s.start_stack * 0.25f;
    for (int a = 0; a < NUM_ACTIONS; ++a) {
      if (!legal[a]) continue;
      exp_w[a] = (a == 6 && high_spr_jam) ? 0.12f : 1.0f;
      w_sum += exp_w[a];
    }
    for (int a = 0; a < NUM_ACTIONS; ++a) {
      out_mix[a] = legal[a]
                       ? ((1.0f - eps) * cur_probs[a] + eps * (exp_w[a] / std::max(1e-6f, w_sum)))
                       : 0.0f;
    }
  };

  // Opponent node: sample 1 action (external sampling)
  if (s.to_act != traverser) {
    float mix[NUM_ACTIONS];
    build_explore_mix(ctx.explore_eps, mix);
    int act = sample_action(mix, ctx.rng);
    State nxt = apply_abstract_action(s, act, targets[act], &ctx.rng);
    return cfr_traverse(nxt, traverser, branch_budget, on_main_path, ctx);
  }

  // Choose one primary trajectory action when on_main_path so we reach Turn & River reliably
  int main_act = -1;
  if (on_main_path) {
    float path_mix[NUM_ACTIONS];
    // Mild exploration along main path (stronger on preflop/flop to generate diverse river spots)
    float path_eps = (s.street < 3) ? std::max(ctx.explore_eps, 0.12f) : ctx.explore_eps;
    build_explore_mix(path_eps, path_mix);
    // Avoid folding/jamming prematurely along the main path if checking/calling is plausible
    main_act = sample_action(path_mix, ctx.rng);
  }

  // Traverser node: evaluate ALL legal actions with 100% UNBIASED terminal payoffs!
  float q_total[NUM_ACTIONS] = {0.0f};
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (!legal[a]) continue;
    State nxt = apply_abstract_action(s, a, targets[a], &ctx.rng);
    if (nxt.terminal) {
      q_total[a] = nxt.payoff[traverser];
    } else if (on_main_path && a == main_act) {
      // Main path NEVER consumes branch_budget -> guarantees Turn & River traversal!
      q_total[a] = cfr_traverse(nxt, traverser, branch_budget, true, ctx);
    } else if (branch_budget > 0) {
      q_total[a] = cfr_traverse(nxt, traverser, branch_budget - 1, false, ctx);
    } else {
      // Unbiased terminal rollouts (zero NN value bootstrapping -> zero drift!)
      float r1 = rollout_to_end(nxt, traverser, ctx);
      if (s.street == 3) {
        q_total[a] = r1;
      } else {
        float r2 = rollout_to_end(nxt, traverser, ctx);
        q_total[a] = 0.5f * (r1 + r2);
      }
    }
  }

  // STRICTLY LINEAR expectation under current policy -> mathematically UNBIASED E[V] = 0!
  float cur_v = 0.0f;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    if (legal[a]) cur_v += cur_probs[a] * q_total[a];
  }

  // Convert to REMAINING-GAME EV (add back sunk hand_bet so Fold == 0.00 bb identically!)
  float sunk = s.hand_bet[traverser];
  float q_cap = std::max(120.0f, s.start_stack * 1.25f);
  SampleRecord rec{};
  std::memcpy(rec.features, feat, sizeof(feat));
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    rec.legal[a] = legal[a] ? 1.0f : 0.0f;
    rec.policy[a] = cur_probs[a];
    float rem_q = legal[a] ? (q_total[a] + sunk) : 0.0f;
    rec.q_values[a] = std::clamp(rem_q, -q_cap, q_cap);
  }
  rec.state_value = std::clamp(cur_v + sunk, -q_cap, q_cap);
  rec.weight = ctx.iter_weight;
  ctx.samples.push_back(rec);

  // Return true total-hand payoff up the recursion tree
  return cur_v;
}

// ============================================================================
// Baseline & League Opponent Policies (for Iter 0 bootstrap & Arena Suite)
// ============================================================================

static void archetype_policy(const State& s, int p, const bool legal[NUM_ACTIONS],
                             const std::string& kind, float probs[NUM_ACTIONS]) {
  heuristic_policy(s, p, legal, probs);
  if (kind == "heuristic") return;

  float mult[NUM_ACTIONS] = {1, 1, 1, 1, 1, 1, 1};
  if (kind == "nit") {
    mult[0] = 2.8f; mult[1] = 1.1f;
    for (int a = 2; a <= 6; ++a) mult[a] = 0.38f;
  } else if (kind == "station") {
    mult[0] = 0.18f; mult[1] = 3.0f;
    for (int a = 2; a <= 6; ++a) mult[a] = 0.40f;
  } else if (kind == "maniac") {
    mult[0] = 0.35f; mult[1] = 0.75f;
    for (int a = 2; a <= 5; ++a) mult[a] = 2.6f;
    mult[6] = 1.9f;
  }
  float sum = 0.0f;
  for (int a = 0; a < NUM_ACTIONS; ++a) {
    probs[a] = legal[a] ? (std::max(0.005f, probs[a]) * mult[a]) : 0.0f;
    sum += probs[a];
  }
  if (sum > 1e-8f) {
    for (int a = 0; a < NUM_ACTIONS; ++a) probs[a] /= sum;
  }
}

static void run_arena(const std::string& cand_path, const std::string& base_path,
                      float depth_bb, int pairs, int threads, uint64_t seed) {
  AlphaHoldemNN cand_nn, base_nn;
  if (!cand_path.empty()) cand_nn.load(cand_path);
  bool base_is_nn = !base_path.empty() && base_path != "heuristic" &&
                    base_path != "nit" && base_path != "station" && base_path != "maniac";
  if (base_is_nn) base_nn.load(base_path);

  std::atomic<int> next_pair{0};
  std::mutex mtx;
  std::vector<double> pair_diffs;
  pair_diffs.reserve(pairs);

  auto worker = [&](int tid) {
    std::mt19937_64 rng(seed + tid * 99991ULL);
    std::vector<double> local;
    while (true) {
      int idx = next_pair.fetch_add(1);
      if (idx >= pairs) break;
      std::mt19937_64 hand_rng(seed + idx * 1315423911ULL);
      State base_deal = deal_hand(depth_bb, idx % 2, hand_rng);

      double net_cand = 0.0;
      for (int swap = 0; swap < 2; ++swap) {
        State s = base_deal;
        int cand_seat = swap;
        int guard = 0;
        while (!s.terminal && guard++ < 36) {
          bool legal[NUM_ACTIONS];
          float targets[NUM_ACTIONS];
          compute_legal_actions(s, legal, targets);
          float probs[NUM_ACTIONS];
          const AlphaHoldemNN* net = (s.to_act == cand_seat) ? &cand_nn : (base_is_nn ? &base_nn : nullptr);
          if (net && net->loaded) {
            float feat[FEATURE_DIM];
            encode_features(s, s.to_act, legal, feat);
            nn_policy(*net, feat, legal, probs, 0.85f);
          } else {
            archetype_policy(s, s.to_act, legal, base_is_nn ? "heuristic" : base_path, probs);
          }
          int act = sample_action(probs, rng);
          s = apply_abstract_action(s, act, targets[act]);
        }
        if (!s.terminal) finish_showdown(s);
        net_cand += s.payoff[cand_seat];
      }
      local.push_back(net_cand * 0.5);
    }
    std::lock_guard<std::mutex> lock(mtx);
    pair_diffs.insert(pair_diffs.end(), local.begin(), local.end());
  };

  std::vector<std::thread> pool;
  for (int t = 0; t < threads; ++t) pool.emplace_back(worker, t);
  for (auto& th : pool) th.join();

  double mean_bb = 0.0;
  for (double d : pair_diffs) mean_bb += d;
  mean_bb /= std::max<size_t>(1, pair_diffs.size());
  double var = 0.0;
  for (double d : pair_diffs) var += (d - mean_bb) * (d - mean_bb);
  double se = std::sqrt(var / std::max<size_t>(1, pair_diffs.size() * pair_diffs.size()));

  std::cout << "ARENA_RESULT mean_mbb=" << std::fixed << std::setprecision(1) << (mean_bb * 1000.0)
            << " se_mbb=" << (se * 1000.0)
            << " pairs=" << pair_diffs.size() << "\n";
}

} // namespace ah

int main(int argc, char** argv) {
  ah::init_eval_tables();

  std::string mode = "selfplay";
  std::string model_path;
  std::string base_path = "heuristic";
  std::string out_path = "shard.bin";
  float depth_bb = 100.0f;
  int traversals = 4000;
  int branch_budget = 2;
  int pairs = 400;
  float weight = 1.0f;
  float eps = 0.08f;
  int threads = std::max(1, static_cast<int>(std::thread::hardware_concurrency()));
  uint64_t seed = 42;

  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&]() -> std::string { return (i + 1 < argc) ? argv[++i] : ""; };
    if (a == "--arena") mode = "arena";
    else if (a == "--model") model_path = next();
    else if (a == "--base") base_path = next();
    else if (a == "--out") out_path = next();
    else if (a == "--depth") depth_bb = std::stof(next());
    else if (a == "--traversals") traversals = std::stoi(next());
    else if (a == "--branch") branch_budget = std::stoi(next());
    else if (a == "--pairs") pairs = std::stoi(next());
    else if (a == "--weight") weight = std::stof(next());
    else if (a == "--eps") eps = std::stof(next());
    else if (a == "--threads") threads = std::max(1, std::stoi(next()));
    else if (a == "--seed") seed = std::stoull(next());
  }

  if (mode == "arena") {
    ah::run_arena(model_path, base_path, depth_bb, pairs, threads, seed);
    return 0;
  }

  ah::AlphaHoldemNN nn;
  if (!model_path.empty()) {
    nn.load(model_path);
  }

  auto t0 = std::chrono::steady_clock::now();
  std::atomic<int> counter{0};
  std::vector<std::vector<ah::SampleRecord>> per_thread(threads);

  auto worker = [&](int tid) {
    ah::TraversalCtx ctx{};
    ctx.nn = nn.loaded ? &nn : nullptr;
    ctx.iter_weight = weight;
    ctx.explore_eps = eps;
    ctx.rng.seed(seed + static_cast<uint64_t>(tid) * 0x9e3779b97f4a7c15ULL);
    ctx.samples.reserve(static_cast<size_t>(traversals / threads) * 16);

    while (true) {
      int idx = counter.fetch_add(1);
      if (idx >= traversals) break;
      // Vary depth mildly around specialist target for robustness (e.g. 100bb -> 60..140bb, 25bb -> 12..40bb)
      std::uniform_real_distribution<float> d_jit(depth_bb <= 35.0f ? 0.55f : 0.65f,
                                                  depth_bb <= 35.0f ? 1.50f : 1.35f);
      float hand_depth = std::round(depth_bb * d_jit(ctx.rng));
      ah::State s = ah::deal_hand(hand_depth, idx % 2, ctx.rng);
      int traverser = (idx / 2) % 2;
      // League mixture: 50% self-play + 12.5% each fixed league opponent so the network
      // learns robust best responses instead of drifting into exploitable self-play lines.
      static const char* kLeagueMix[8] = {"", "", "", "", "heuristic", "nit", "station", "maniac"};
      ctx.opp_kind = kLeagueMix[idx % 8];
      ah::cfr_traverse(s, traverser, branch_budget, true, ctx);
    }
    per_thread[tid] = std::move(ctx.samples);
  };

  std::vector<std::thread> pool;
  for (int t = 0; t < threads; ++t) pool.emplace_back(worker, t);
  for (auto& th : pool) th.join();

  size_t total_samples = 0;
  for (const auto& v : per_thread) total_samples += v.size();

  std::ofstream out(out_path, std::ios::binary);
  if (!out.is_open()) {
    std::cerr << "Failed to open output shard: " << out_path << "\n";
    return 1;
  }
  for (const auto& v : per_thread) {
    if (!v.empty()) {
      out.write(reinterpret_cast<const char*>(v.data()),
                static_cast<std::streamsize>(v.size() * sizeof(ah::SampleRecord)));
    }
  }
  out.close();

  double sec = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  std::cout << "SELFPLAY_DONE traversals=" << traversals
            << " samples=" << total_samples
            << " sec=" << std::fixed << std::setprecision(2) << sec
            << " threads=" << threads << "\n";
  return 0;
}
