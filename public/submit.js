document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('msg');
  const data = Object.fromEntries(new FormData(e.target).entries());
  msg.textContent = 'Sending...';
  try {
    const res = await fetch('/api/saved?updates=submit-show', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      msg.textContent = 'Got it. Your show is in the review queue' +
        (body.tier ? ' (verification tier: ' + body.tier + ')' : '') +
        '. A person approves it before it appears. Thank you for keeping local music visible.';
      e.target.reset();
    } else {
      msg.textContent = body?.error?.message || 'That did not go through. Check the fields and try again.';
    }
  } catch {
    msg.textContent = 'That did not go through. Check your connection and try again.';
  }
});
