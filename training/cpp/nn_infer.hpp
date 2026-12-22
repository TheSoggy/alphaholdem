#pragma once

#include <cmath>
#include <cstdint>
#include <fstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace ah {

constexpr uint32_t NN_MAGIC = 0x43444841; // "AHDC"
constexpr uint32_t NN_VERSION = 1;
constexpr float NN_VALUE_SCALE = 25.0f;
constexpr int FEATURE_DIM = 224;
constexpr int NUM_ACTIONS = 7;
constexpr int HEAD_DIM = 15;

struct QuantizedLinear {
  int out_features = 0;
  int in_features = 0;
  std::vector<int8_t> weights;
  std::vector<float> scales;
  std::vector<float> bias;
};

struct LayerNormParams {
  int dim = 0;
  std::vector<float> gamma;
  std::vector<float> beta;
};

struct ResBlock {
  QuantizedLinear fc1;
  LayerNormParams ln1;
  QuantizedLinear fc2;
  LayerNormParams ln2;
};

struct NNOutput {
  float policy_logits[NUM_ACTIONS];
  float q_values[NUM_ACTIONS]; // In BB (already unscaled by NN_VALUE_SCALE)
  float state_value;           // In BB
};

class AlphaHoldemNN {
 public:
  int input_dim = FEATURE_DIM;
  int hidden_dim = 256;
  int num_blocks = 4;
  bool loaded = false;

  QuantizedLinear fc_in;
  LayerNormParams ln_in;
  std::vector<ResBlock> blocks;
  QuantizedLinear fc_head;

  bool load(const std::string& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f.is_open()) return false;

    uint32_t hdr[5];
    f.read(reinterpret_cast<char*>(hdr), sizeof(hdr));
    if (!f || hdr[0] != NN_MAGIC || hdr[1] != NN_VERSION) {
      throw std::runtime_error("Invalid AHDC model header in " + path);
    }
    input_dim = static_cast<int>(hdr[2]);
    hidden_dim = static_cast<int>(hdr[3]);
    num_blocks = static_cast<int>(hdr[4]);

    auto read_lin = [&](QuantizedLinear& lin, int out_f, int in_f) {
      lin.out_features = out_f;
      lin.in_features = in_f;
      lin.weights.resize(static_cast<size_t>(out_f) * in_f);
      lin.scales.resize(out_f);
      lin.bias.resize(out_f);
      f.read(reinterpret_cast<char*>(lin.weights.data()), lin.weights.size());
      f.read(reinterpret_cast<char*>(lin.scales.data()), out_f * sizeof(float));
      f.read(reinterpret_cast<char*>(lin.bias.data()), out_f * sizeof(float));
    };

    auto read_ln = [&](LayerNormParams& ln, int dim) {
      ln.dim = dim;
      ln.gamma.resize(dim);
      ln.beta.resize(dim);
      f.read(reinterpret_cast<char*>(ln.gamma.data()), dim * sizeof(float));
      f.read(reinterpret_cast<char*>(ln.beta.data()), dim * sizeof(float));
    };

    read_lin(fc_in, hidden_dim, input_dim);
    read_ln(ln_in, hidden_dim);
    blocks.resize(num_blocks);
    for (int b = 0; b < num_blocks; ++b) {
      read_lin(blocks[b].fc1, hidden_dim, hidden_dim);
      read_ln(blocks[b].ln1, hidden_dim);
      read_lin(blocks[b].fc2, hidden_dim, hidden_dim);
      read_ln(blocks[b].ln2, hidden_dim);
    }
    read_lin(fc_head, HEAD_DIM, hidden_dim);
    loaded = static_cast<bool>(f);
    return loaded;
  }

  static void linear_forward(const QuantizedLinear& lin, const float* x, float* out) {
    const int out_f = lin.out_features;
    const int in_f = lin.in_features;
    const int8_t* w = lin.weights.data();
    const float* s = lin.scales.data();
    const float* b = lin.bias.data();
    for (int o = 0; o < out_f; ++o) {
      const int8_t* row = w + static_cast<size_t>(o) * in_f;
      float acc = 0.0f;
      for (int i = 0; i < in_f; ++i) {
        acc += static_cast<float>(row[i]) * x[i];
      }
      out[o] = acc * s[o] + b[o];
    }
  }

  static void layernorm_relu(const LayerNormParams& ln, const float* x, float* out,
                             const float* residual = nullptr) {
    const int d = ln.dim;
    float mean = 0.0f;
    for (int i = 0; i < d; ++i) mean += x[i];
    mean /= static_cast<float>(d);
    float var = 0.0f;
    for (int i = 0; i < d; ++i) {
      float diff = x[i] - mean;
      var += diff * diff;
    }
    var /= static_cast<float>(d);
    float inv_std = 1.0f / std::sqrt(var + 1e-5f);
    for (int i = 0; i < d; ++i) {
      float v = (x[i] - mean) * inv_std * ln.gamma[i] + ln.beta[i];
      if (residual) v += residual[i];
      out[i] = v > 0.0f ? v : 0.0f;
    }
  }

  NNOutput eval(const float* features) const {
    thread_local std::vector<float> h, tmp, u;
    if (static_cast<int>(h.size()) < hidden_dim) {
      h.resize(hidden_dim);
      tmp.resize(hidden_dim);
      u.resize(hidden_dim);
    }

    linear_forward(fc_in, features, tmp.data());
    layernorm_relu(ln_in, tmp.data(), h.data(), nullptr);

    for (int b = 0; b < num_blocks; ++b) {
      linear_forward(blocks[b].fc1, h.data(), tmp.data());
      layernorm_relu(blocks[b].ln1, tmp.data(), u.data(), nullptr);
      linear_forward(blocks[b].fc2, u.data(), tmp.data());
      layernorm_relu(blocks[b].ln2, tmp.data(), h.data(), h.data());
    }

    float raw[HEAD_DIM];
    linear_forward(fc_head, h.data(), raw);

    NNOutput out{};
    for (int a = 0; a < NUM_ACTIONS; ++a) {
      out.policy_logits[a] = raw[a];
      out.q_values[a] = raw[NUM_ACTIONS + a] * NN_VALUE_SCALE;
    }
    out.state_value = raw[HEAD_DIM - 1] * NN_VALUE_SCALE;
    return out;
  }
};

} // namespace ah
