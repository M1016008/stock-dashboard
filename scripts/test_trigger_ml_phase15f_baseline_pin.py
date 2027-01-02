#!/usr/bin/env python3
"""The monthly scans take their conditions from the two pinned reference files. Synthetic files only; no DB, no HOME."""

import copy
import hashlib
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

try:
    import numpy  # noqa: F401
except ModuleNotFoundError:  # the code under test never calls numpy; CI has none
    sys.modules["numpy"] = types.ModuleType("numpy")

import test_trigger_ml_phase15f_ops as base
import trigger_ml_phase15f_ops as ops

COLUMNS = [{"name": "maSlope"}]
END = "2026-10-02"


def manifest(dataset_id, scan_id, below):
    config = {"startDate": "2022-09-13", "endDate": "2026-06-23", "timeframe": "MONTHLY", "nearDistancePct": 5,
              "belowZoneToleranceEnabled": below, "maxBelowZonePct": 3 if below else 0, "researchLongRange": True}
    return {"datasetId": dataset_id, "datasetSha256": dataset_id + "-sha", "sourceHistoricalScanJobId": scan_id,
            "featureSchemaVersion": 1, "labelSchemaVersion": 1, "featureColumns": COLUMNS, "labelColumns": [],
            "timeframe": "MONTHLY", "ma1Period": 20, "ma2Period": 25, "analysisCutoffDate": "2026-09-18",
            "pathSchemaVersion": "v1", "checkpoints": ["D0"], "trainingInputPolicy": "FEATURE_REGISTRY_ONLY",
            "sourceUniverseContract": "PIT", "splitPolicy": {"validationStart": "2024-09-13", "testStart": "2025-09-16"},
            "sourceFilters": {"sourceTriggerConfig": config, "outcomeRequest": {"historicalScanJobId": scan_id},
                              "outcomeEventSelector": "STATUS_CHANGED" if below else "NEAR_ENTERED"}}


class ManifestPipeline(base.FakePipeline):
    """Writes the dataset manifest each scan would lead to; `change` alters one condition of one side."""

    def __init__(self, output, change=None):
        super().__init__(output)
        self.change = change

    def dataset(self, key, scan_id, baseline, below):
        made = copy.deepcopy(baseline)
        made.update(datasetId="below-dataset" if below else "near-dataset", sourceHistoricalScanJobId=scan_id,
                    datasetSha256="below-sha" if below else "near-sha", analysisCutoffDate=END)
        # As the scan stores its request (run-trigger-research-long-scan.ts) and the dataset copies it into the manifest.
        made["sourceFilters"]["sourceTriggerConfig"] |= {
            "startDate": "2022-09-13", "endDate": END, "researchLongRange": True,
            **({"belowZoneToleranceEnabled": True, "maxBelowZonePct": 3} if below else {})}
        made["sourceFilters"]["outcomeRequest"]["historicalScanJobId"] = scan_id
        if self.change == below:
            made["sourceFilters"]["sourceTriggerConfig"]["nearDistancePct"] = 6
        self.calls.append(("dataset", below))
        path = self.output / f"{key}.json"
        path.write_text(json.dumps(made))
        return str(path)


class BaselinePinTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root, self.output = Path(temp.name) / "ops", Path(temp.name) / "forward"
        self.output.mkdir()
        self.files = {False: Path(temp.name) / "near.json", True: Path(temp.name) / "below.json"}
        for below, path in self.files.items():
            path.write_text(json.dumps(manifest("old-below" if below else "old-near", f"old-scan-{below}", below)))
        self.sha = {below: hashlib.sha256(path.read_bytes()).hexdigest() for below, path in self.files.items()}
        plan = {"trackA": {"baselineDatasetId": "old-near"}, "trackD": {"sourceDatasetId": "old-below"}}
        for target, name, value in (
                (ops.monitor, "BASELINE_MANIFEST", self.files[False]), (ops, "NEAR_BASELINE", self.files[False]),
                (ops.prospective, "BELOW_BASELINE", self.files[True]), (ops, "BELOW_BASELINE", self.files[True]),
                (ops.prospective, "NEAR_BASELINE_SHA256", self.sha[False]),
                (ops.prospective, "BELOW_BASELINE_SHA256", self.sha[True]),
                (ops.monitor, "load_plan", lambda: (plan, {"featureColumns": COLUMNS}))):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def monthly(self, pipeline):
        """Real frozen_identity, verify_manifest and validate_source; only the big row files and the report are faked."""
        with patch.object(ops, "status", side_effect=lambda *_: base.current(new=True)), \
             patch.object(ops.monitor, "source_rows"), patch.object(ops.prospective, "audited_below_rows"), \
             patch.object(ops.monitor, "registry", side_effect=lambda _: pipeline.registry), \
             patch.object(ops, "monthly_report", return_value="report"):
            return ops.monthly(self.root, self.output / "no.db", self.output, pipeline, now=base.NOW)

    def assert_failed(self, pipeline, pattern, error=ValueError):
        with self.assertRaisesRegex(error, pattern):
            self.monthly(pipeline)
        self.assertEqual(pipeline.registry["batches"], [])
        runs = [ops.read(path) for path in (self.root / "runs").glob("*.json")]
        self.assertEqual([run["status"] for run in runs], ["FAILED"])
        return [call[0] for call in pipeline.calls]

    def test_same_conditions_append(self):
        pipeline = ManifestPipeline(self.output)
        self.assertEqual(self.monthly(pipeline)["status"], "APPENDED")
        self.assertEqual(len(pipeline.registry["batches"]), 1)

    def test_one_changed_condition_stops_before_append(self):
        for below in (False, True):
            with self.subTest(below=below):
                self.root = self.root.with_name(f"ops-{below}")
                calls = self.assert_failed(ManifestPipeline(self.output, below), "prospective_source_contract_changed")
                self.assertEqual(calls, ["scan", "dataset"] * (2 if below else 1))

    def test_changed_broken_or_missing_file_stops_before_any_scan(self):
        for below, path in self.files.items():
            good = path.read_bytes()
            for name, content in (("changed", good.replace(b'"nearDistancePct": 5', b'"nearDistancePct": 6')),
                                  ("broken", good[:-9]), ("missing", None)):
                with self.subTest(below=below, name=name):
                    self.root = self.root.with_name(f"ops-{below}-{name}")
                    path.unlink() if content is None else path.write_bytes(content)
                    self.assertEqual(self.assert_failed(ManifestPipeline(self.output), path.name,
                                                        FileNotFoundError if content is None else ValueError), [])
            path.write_bytes(good)

    def test_scan_is_asked_with_the_pinned_file_of_its_side(self):
        pipeline = ops.ExistingPipeline(self.root, self.output / "no.db", self.output)
        for below, path in self.files.items():
            with patch.object(pipeline, "command", return_value=[b'{"researchJobId":"new"}']) as command:
                self.assertEqual(pipeline.scan("key", json.loads(path.read_text()), END, below), "new")
            self.assertEqual(command.call_args.args[1][1:], [
                "scripts/run-trigger-research-long-scan.ts", "--source-manifest", str(path),
                "--source-manifest-sha256", self.sha[below], "--start-date", "2022-09-13", "--end-date", END,
                *(["--enable-below-zone"] if below else [])])


if __name__ == "__main__":
    unittest.main()
