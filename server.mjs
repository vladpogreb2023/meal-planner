import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const ROOT = new URL('.', import.meta.url).pathname;
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.svg':'image/svg+xml' };

function send(res, status, data, type='application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

async function analyzeFood(imageDataUrl) {
  if (!process.env.OPENAI_API_KEY) throw new Error('На сервере не задан OPENAI_API_KEY.');
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(imageDataUrl || '');
  if (!match) throw new Error('Формат фото не поддерживается. Используй JPG, PNG или WEBP.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 12 * 1024 * 1024) throw new Error('Фото слишком большое. Максимум 12 МБ.');

  const prompt = `Ты помощник по оценке пищевой ценности еды на фотографии. Определи видимые блюда и ингредиенты. Оцени съедобную массу каждого компонента в граммах, используя осторожную оценку. Не выдумывай скрытые ингредиенты; если масло/соус не видны, не добавляй их. Верни только JSON без markdown в формате: {"dish_name":"короткое название","items":[{"name":"название продукта","estimated_grams":150,"kcal_per_100g":165,"protein_per_100g":31,"fat_per_100g":3.6,"carbs_per_100g":0}]}. Значения на 100 г должны быть реалистичными средними оценками. Если невозможно уверенно определить блюдо, укажи наиболее вероятный вариант и используй небольшую уверенность в названии; не утверждай, что вес измерен точно. Не включай посуду, украшения и несъедобные объекты.`;

  const apiRes = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_VISION_MODEL || 'gpt-4.1-mini',
      input: [{ role: 'user', content: [
        { type: 'input_text', text: prompt },
        { type: 'input_image', image_url: imageDataUrl, detail: 'high' }
      ] }],
      max_output_tokens: 1200
    })
  });
  const payload = await apiRes.json().catch(() => ({}));
  if (!apiRes.ok) throw new Error(payload.error?.message || `Ошибка сервиса распознавания (${apiRes.status}).`);
  let output = payload.output_text || '';
  if (!output) output = (payload.output || []).flatMap(x => x.content || []).filter(x => x.type === 'output_text').map(x => x.text).join('\n');
  output = output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try { parsed = JSON.parse(output); } catch { throw new Error('ИИ вернул ответ, который не удалось прочитать. Попробуй ещё раз.'); }
  if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) throw new Error('На фото не удалось распознать продукты. Попробуй снять блюдо крупнее.');
  parsed.items = parsed.items.slice(0, 20).map(x => ({
    name: String(x.name || 'Продукт').slice(0, 100),
    estimated_grams: Math.min(3000, Math.max(1, Number(x.estimated_grams) || 100)),
    kcal_per_100g: Math.min(1000, Math.max(0, Number(x.kcal_per_100g) || 0)),
    protein_per_100g: Math.min(100, Math.max(0, Number(x.protein_per_100g) || 0)),
    fat_per_100g: Math.min(100, Math.max(0, Number(x.fat_per_100g) || 0)),
    carbs_per_100g: Math.min(100, Math.max(0, Number(x.carbs_per_100g) || 0))
  }));
  parsed.dish_name = String(parsed.dish_name || 'Блюдо по фото').slice(0, 100);
  return parsed;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'POST' && url.pathname === '/api/analyze-food') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 18 * 1024 * 1024) return send(res, 413, { error: 'Запрос слишком большой.' });
      }
      let data;
      try { data = JSON.parse(body); } catch { return send(res, 400, { error: 'Некорректный запрос.' }); }
      try { return send(res, 200, await analyzeFood(data.image)); }
      catch (e) { return send(res, 400, { error: e.message || 'Не удалось проанализировать фото.' }); }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Метод не поддерживается.' });
    const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const safe = normalize(pathname).replace(/^([.][.][/\\])+/, '').replace(/^[/\\]+/, '');
    const file = join(ROOT, safe);
    if (!file.startsWith(ROOT)) return send(res, 403, { error: 'Доступ запрещён.' });
    const content = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch (e) {
    send(res, 404, { error: 'Файл не найден.' });
  }
});
server.listen(PORT, () => console.log(`Meal planner is running on port ${PORT}`));
