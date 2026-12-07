export function chooseModel(models, preferred = "") {
  const list = Array.isArray(models) ? models : [];
  if (preferred) {
    const match = list.find((item) => item?.name === preferred || item?.model === preferred);
    return match?.name || null;
  }
  if (!list.length) return null;
  const ranked = [...list].sort((left, right) => {
    const leftScore = parameterScore(left?.name || left?.model || "");
    const rightScore = parameterScore(right?.name || right?.model || "");
    if (leftScore !== rightScore) return leftScore - rightScore;
    return (left?.size ?? Number.POSITIVE_INFINITY) - (right?.size ?? Number.POSITIVE_INFINITY);
  });
  return ranked[0]?.name || null;
}

function parameterScore(name) {
  const match = String(name).match(/(\d+(?:\.\d+)?)\s*b/i);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}
