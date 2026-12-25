// Nominal VRAM and the guest-visible MiB are separate. Prices and software
// builds are examples for this simulator, not cloud offers or driver packages.
const classic = { driver: "550.54.15", cuda: "12.4", torch: "2.5.1+cu124" };
const blackwell = { driver: "580.95.05", cuda: "13.0", torch: "2.9.1+cu130" };
const rubin = { driver: "615.57.03", cuda: "13.4", torch: "2.13.0.dev0+cu134" };

function gpu(label, gb, memory, rate, family, capability, use, runtime, options = {}) {
  return {
    label,
    name: label,
    gb,
    memory,
    mib: gb * 1024,
    rate,
    family,
    capability,
    use,
    ...runtime,
    ...options,
  };
}

export const gpus = {
  rubin: gpu("Vera Rubin", 288, "HBM4", 8.99, "Rubin", "10.7", "Frontier model training", rubin, {
    name: "NVIDIA Rubin",
    host: { cpu: "NVIDIA Vera", architecture: "aarch64" },
  }),
  b300: gpu(
    "NVIDIA B300",
    288,
    "HBM3e",
    6.49,
    "Blackwell Ultra",
    "10.3",
    "High-throughput inference",
    blackwell,
  ),
  b200: gpu(
    "NVIDIA B200",
    180,
    "HBM3e",
    5.49,
    "Blackwell",
    "10.0",
    "FP4 training and inference",
    blackwell,
  ),
  b100: gpu("NVIDIA B100", 192, "HBM3e", 4.49, "Blackwell", "10.0", "Experimental profile", blackwell, {
    experimental: true,
  }),
  h200: gpu("NVIDIA H200", 141, "HBM3e", 3.79, "Hopper", "9.0", "Long-context inference", classic),
  h100: gpu("NVIDIA H100", 80, "HBM3", 2.99, "Hopper", "9.0", "Large-scale training", classic, {
    name: "NVIDIA H100 80GB HBM3",
    mib: 81559,
  }),
  a100: gpu("NVIDIA A100", 80, "HBM2e", 1.89, "Ampere", "8.0", "Training and inference", classic, {
    name: "NVIDIA A100-SXM4-80GB",
  }),
  l40s: gpu("NVIDIA L40S", 48, "GDDR6", 1.19, "Ada", "8.9", "Video and generative AI", classic),
  l4: gpu("NVIDIA L4", 24, "GDDR6", 0.45, "Ada", "8.9", "Efficient inference", classic),
  pro6000: gpu(
    "RTX PRO 6000",
    96,
    "GDDR7",
    2.19,
    "Blackwell",
    "12.0",
    "Professional rendering",
    blackwell,
    {
      name: "NVIDIA RTX PRO 6000 Blackwell Workstation Edition",
    },
  ),
  rtx5090: gpu("RTX 5090", 32, "GDDR7", 0.99, "Blackwell", "12.0", "Local AI development", blackwell, {
    name: "NVIDIA GeForce RTX 5090",
  }),
  rtx4090: gpu("RTX 4090", 24, "GDDR6X", 0.69, "Ada", "8.9", "Rendering and prototyping", classic, {
    name: "NVIDIA GeForce RTX 4090",
    mib: 24564,
  }),
};
