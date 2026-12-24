// Runs in the review page. page.mjs puts it there, together with the key of this review and the words to show.
const { key, text } = JSON.parse(document.getElementById("data").textContent);

async function send(path, body) {
  const headers = { "content-type": "application/json", "x-review-key": key };
  let response;
  try {
    response = await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new Error(text.lost);
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
}

const DONE = {
  yes: text.installed,
  later: text.snoozed,
  no: text.declined,
  keep: text.kept,
  remove: text.removed,
};

function start(card) {
  const { id, rev } = card.dataset;
  const result = card.querySelector(".result");
  const footer = card.querySelector("footer");
  const boxes = [...card.querySelectorAll("[type=checkbox]")];

  const tell = (message, mood) => {
    result.hidden = false;
    result.className = `result ${mood}`;
    result.textContent = message;
  };
  const lock = (on) => {
    for (const control of card.querySelectorAll("button, input")) control.disabled = on;
  };

  function offerUndo() {
    const button = document.createElement("button");
    button.textContent = text.undo;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await send("/undo", { id });
        tell(text.undone, "good");
      } catch (error) {
        tell(error.message, "bad");
      }
    };
    result.append(button);
  }

  async function decide(answer) {
    const skip = boxes.filter((box) => !box.checked).map((box) => box.value);
    const note = footer.querySelector("input").value.trim();
    lock(true);
    try {
      await send("/answer", { id, rev, answer, skip, note });
      footer.hidden = true;
      tell(DONE[answer], "good");
      if (answer === "yes") offerUndo();
    } catch (error) {
      lock(false);
      tell(error.message, "bad");
    }
  }

  for (const button of card.querySelectorAll("[data-all]")) {
    button.onclick = () => {
      for (const box of boxes) box.checked = button.dataset.all !== "";
    };
  }
  for (const button of card.querySelectorAll("[data-answer]")) {
    button.onclick = () => decide(button.dataset.answer);
  }
}

for (const card of document.querySelectorAll("article")) start(card);

const end = document.getElementById("end");
end.onclick = async () => {
  end.disabled = true;
  try {
    await send("/finish", {});
  } catch {
    // The review is over either way.
  }
  end.replaceWith(text.finished);
};
