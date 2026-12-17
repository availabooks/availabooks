// VoiceWave's voice list, read into the entries the Narration tab's chooser shows.

import test from "node:test";
import assert from "node:assert/strict";

test("VoiceWave's voice list becomes names, avatars and samples", async () => {
  const { voiceEntries, voiceGender, prettyName, defaultAvatar, sampleUrl } = await import("../background/voiceLibrary.js");
  assert.equal(prettyName("academic_lecturer_experienced"), "Academic Lecturer Experienced");
  assert.equal(prettyName("Calm_Reader"), "Calm Reader");
  // Every sample is VoiceWave's library/audio/<voice id>_en.mp3.
  assert.equal(sampleUrl("academic_logic_depths"), "https://eu-central-1.linodeobjects.com/voicewave-ai/library/audio/academic_logic_depths_en.mp3");
  const response = {
    data: {
      voices: [
        { voice: "academic_logic_depths", name: "academic_logic_depths", media: { avatar: "library/avatars/academic_logic_depths-80px.png" } },
        { voice: "bold_host", name: "Bold Host", avatar_url: "/img/bold.png", gender: "Female" },
        { voice: "bold_host", name: "Bold Host (again)" },
      ],
    },
  };
  assert.deepEqual(voiceEntries(response), [
    {
      id: "academic_logic_depths",
      name: "Academic Logic Depths",
      avatar: "https://eu-central-1.linodeobjects.com/voicewave-ai/library/avatars/academic_logic_depths-80px.png",
      sample: "https://eu-central-1.linodeobjects.com/voicewave-ai/library/audio/academic_logic_depths_en.mp3",
      gender: null,
    },
    { id: "bold_host", name: "Bold Host", avatar: "https://space.voicewave.ai/img/bold.png", sample: sampleUrl("bold_host"), gender: "female" },
  ]);
  // No avatar in the list: VoiceWave's naming.
  assert.equal(voiceEntries([{ id: "x_y", name: "X" }, { id: "y_z", name: "Y" }])[0].avatar, defaultAvatar("x_y"));
  assert.deepEqual(voiceEntries({ nothing: true }), []);
  // Gender: a gender/sex field, a level or two down, or a tag; the Options field wins.
  assert.equal(voiceGender({ gender: "Female" }), "female");
  assert.equal(voiceGender({ meta: { sex: "M" } }), "male");
  assert.equal(voiceGender({ labels: { gender: "male" } }), "male");
  assert.equal(voiceGender({ tags: ["calm", "female"] }), "female");
  assert.equal(voiceGender({ tags: ["f"] }), null);
  assert.equal(voiceGender({ name: "Male Narrator" }), null);
  assert.equal(voiceGender({}), null);
  assert.equal(voiceGender({ info: { kind: "woman" }, gender: "male" }, "info.kind"), "female");
});

