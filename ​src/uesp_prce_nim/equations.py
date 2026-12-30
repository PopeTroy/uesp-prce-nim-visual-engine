from dataclasses import dataclass
import numpy as np


@dataclass(frozen=True)
class DiagnosticThresholds:
    max_td: float = 0.22
    min_shi: float = 0.85
    alpha: float = 0.65
    lambda_ocr: float = 0.40
    gamma: float = 0.50
    s_min: float = 0.25
    s_max: float = 0.85


@dataclass(frozen=True)
class DiagnosticReport:
    td: float
    shi: float
    apex_strength: float
    passed: bool


def dimensional_tension(
    u_blueprint: np.ndarray,
    v_frame: np.ndarray,
    weights: np.ndarray | None = None,
    ocr_cer: float = 0.0,
    lambda_ocr: float = 0.40,
) -> float:
    diff = u_blueprint - v_frame
    w = np.ones_like(diff) if weights is None else weights
    weighted_l2 = float(np.sqrt(np.sum(w * (diff ** 2))))
    return weighted_l2 + lambda_ocr * ocr_cer


def structural_harmonic_index(
    v_stages: list[np.ndarray],
    v_base: np.ndarray,
    ssim_scores: list[float],
    alpha: float = 0.65,
) -> float:
    if not v_stages or len(v_stages) != len(ssim_scores):
        raise ValueError("v_stages and ssim_scores must be non-empty and equal length.")
    base_norm = np.linalg.norm(v_base) + 1e-8
    terms = []
    for vk, ssim_k in zip(v_stages, ssim_scores):
        cos_sim = float(np.dot(vk, v_base) / ((np.linalg.norm(vk) + 1e-8) * base_norm))
        terms.append(alpha * cos_sim + (1.0 - alpha) * ssim_k)
    return float(np.mean(terms))


def apex_stabilization_force(
    td: float,
    shi: float,
    cfg: DiagnosticThresholds,
) -> float:
    if td <= cfg.max_td:
        return 0.0
    raw = cfg.gamma * (td - cfg.max_td) / (1.0 - shi + 1e-6)
    return float(np.clip(raw, cfg.s_min, cfg.s_max))


def evaluate_frame(
    u_blueprint: np.ndarray,
    v_base: np.ndarray,
    v_stages: list[np.ndarray],
    ssim_scores: list[float],
    ocr_cer: float = 0.0,
    cfg: DiagnosticThresholds = DiagnosticThresholds(),
) -> DiagnosticReport:
    td = dimensional_tension(u_blueprint, v_stages[-1], ocr_cer=ocr_cer, lambda_ocr=cfg.lambda_ocr)
    shi = structural_harmonic_index(v_stages, v_base, ssim_scores, alpha=cfg.alpha)
    apex = apex_stabilization_force(td, shi, cfg)
    passed = (td <= cfg.max_td) and (shi >= cfg.min_shi)
    return DiagnosticReport(td=td, shi=shi, apex_strength=apex, passed=passed)


def effective_throughput(total_frames: int, accepted_frames: int, wall_seconds: float) -> float:
    if wall_seconds <= 0 or total_frames <= 0:
        return 0.0
    raw_fps = total_frames / wall_seconds
    pass_rate = accepted_frames / total_frames
    return raw_fps * pass_rate
