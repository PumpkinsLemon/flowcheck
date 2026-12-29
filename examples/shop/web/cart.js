document.querySelector('#quote').addEventListener('click', async () => {
  const response = await fetch('/api/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quantity: 2 }),
  });
  const result = await response.json();
  document.querySelector('#amount').textContent = '¥' + result.amount;
});
