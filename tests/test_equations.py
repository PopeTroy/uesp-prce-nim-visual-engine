import numpy as np
from uesp_prce_nim.equations import (
    DiagnosticThresholds,
    effective_throughput,
    evaluate_frame,
)


def test_pass_gate_when_aligned():
    u = np.array([1.0, 0.5, 0.2])
    v = np.array([0.99, 0.51, 0.20])
    report = evaluate_frame(
        u_blueprint=u,
        v_base=u,
        v_stages=[v],
        ssim_scores=[0.96],
        ocr_cer=0.0,
        cfg=DiagnosticThresholds(),
    )
    assert report.passed is True
    assert report.apex_strength == 0.0


def test_apex_triggers_on_drift():
    u = np.array([1.0, 0.0, 0.0])
    v = np.array([0.4, 0.8, 0.2])
    report = evaluate_frame(
        u_blueprint=u,
        v_base=u,
        v_stages=[v],
        ssim_scores=[0.55],
        ocr_cer=0.15,
    )
    assert report.passed is False
    assert 0.25 <= report.apex_strength <= 0.85


def test_effective_throughput():
    assert effective_throughput(total_frames=20, accepted_frames=16, wall_seconds=8.0) == 2.0
