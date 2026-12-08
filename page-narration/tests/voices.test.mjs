// Which voices narrate the book: config.json's "narration", then narration.json.

import test from "node:test";
import assert from "node:assert/strict";
import { chooseNarration, configIsComplete, narrationFromConfig } from "../background/voices.js";
import { narrationProblems } from "../../build/narration-config.js";

test("config.json's narration is read, and anything malformed is left blank", () => {
  assert.deepEqual(narrationFromConfig({ narration: { voices: { heading: " bold_host ", body: "calm_reader" }, speed: 1.1 } }), {
    voices: { heading: "bold_host", body: "calm_reader" },
    speed: 1.1,
  });
  assert.deepEqual(narrationFromConfig({ title: "No narration" }), { voices: { heading: "", body: "" }, speed: null });
  assert.deepEqual(narrationFromConfig({ narration: { voices: { heading: 3 }, speed: 9 } }), { voices: { heading: "", body: "" }, speed: null });
  assert.deepEqual(narrationFromConfig(null), { voices: { heading: "", body: "" }, speed: null });
});

test("config.json's voices win; narration.json fills in a role it leaves out", () => {
  const config = narrationFromConfig({ narration: { voices: { body: "calm_reader" } } });
  assert.equal(configIsComplete(config), false);
  assert.deepEqual(chooseNarration(config, { voices: { heading: "old_heading", body: "old_body" }, speed: 0.9 }), {
    voices: { heading: "old_heading", body: "calm_reader" },
    sources: { heading: "narration.json", body: "config.json" },
    speed: 0.9,
  });
  const full = narrationFromConfig({ narration: { voices: { heading: "h", body: "b" }, speed: 1.2 } });
  assert.equal(configIsComplete(full), true);
  assert.deepEqual(chooseNarration(full, { speed: 0.8 }).speed, 1.2);
  assert.deepEqual(chooseNarration(null, null), { voices: { heading: "", body: "" }, sources: { heading: null, body: null }, speed: null });
});

test("what the extension reads is what the build's check accepts", () => {
  const good = { narration: { voices: { heading: "bold_host", body: "calm_reader" }, speed: 1 } };
  assert.deepEqual(narrationProblems(good), []);
  assert.deepEqual(narrationProblems({}), []);
  assert.equal(narrationProblems({ narration: "calm_reader" }).length, 1);
  assert.equal(narrationProblems({ narration: { voices: { heading: "", narrator: "x" } } }).length, 2);
  assert.equal(narrationProblems({ narration: { speed: 3 } }).length, 1);
});

test("VoiceWave's voice list becomes names, avatars and samples", async () => {
  const { voiceEntries, prettyName, defaultAvatar } = await import("../background/voiceLibrary.js");
  assert.equal(prettyName("academic_lecturer_experienced"), "Academic Lecturer Experienced");
  assert.equal(prettyName("Calm_Reader"), "Calm Reader");
  const response = {
    data: {
      voices: [
        { voice: "academic_lecturer_experienced", name: "academic_lecturer_experienced", language: "en",
          media: { avatar: "library/avatars/academic_lecturer_experienced-80px.png", sample_audio: "library/audio/academic_logic_depths_en.mp3" } },
        { voice: "bold_host", name: "Bold Host", avatar_url: "/img/bold.png" },
        { voice: "bold_host", name: "Bold Host (again)" },
      ],
    },
  };
  assert.deepEqual(voiceEntries(response), [
    {
      id: "academic_lecturer_experienced",
      name: "Academic Lecturer Experienced",
      avatar: "https://eu-central-1.linodeobjects.com/voicewave-ai/library/avatars/academic_lecturer_experienced-80px.png",
      sample: "https://eu-central-1.linodeobjects.com/voicewave-ai/library/audio/academic_logic_depths_en.mp3",
    },
    {
      id: "bold_host",
      name: "Bold Host",
      avatar: "https://space.voicewave.ai/img/bold.png",
      sample: null,
      // No sample: the entry is kept, for the page to offer to copy.
      entry: JSON.stringify(response.data.voices[1], null, 2),
    },
  ]);
  // A sample given by name only: VoiceWave's library address, with the language.
  const named = voiceEntries([
    { voice: "academic_lecturer_experienced", name: "Academic", sample: "academic_logic_depths", language: "en-US" },
    { voice: "bold_host_x", name: "Bold", preview_audio: "library/audio/bold_intro_fr" },
    { voice: "calm_reader_x", name: "Calm", audio_format: "mp3" },
  ]);
  assert.deepEqual(named.map((voice) => voice.sample), [
    "https://eu-central-1.linodeobjects.com/voicewave-ai/library/audio/academic_logic_depths_en.mp3",
    "https://eu-central-1.linodeobjects.com/voicewave-ai/library/audio/bold_intro_fr.mp3",
    null,
  ]);
  // No avatar in the list: VoiceWave's naming.
  assert.equal(voiceEntries([{ id: "x_y", name: "X" }, { id: "y_z", name: "Y" }])[0].avatar, defaultAvatar("x_y"));
  assert.deepEqual(voiceEntries({ nothing: true }), []);
});
