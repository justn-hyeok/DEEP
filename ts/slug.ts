// Revised Romanization, letter by letter. It only has to be readable and stable.
const ONSET = 'g kk n d tt r m b pp s ss  j jj ch k t p h'.split(' ')
const VOWEL = 'a ae ya yae eo e yeo ye o wa wae oe yo u wo we wi yu eu ui i'.split(' ')
const CODA = ' k k k n n n t l k m p t t p l m p p t t ng t t k t p t'.split(' ')

/** A bot id spelled from a shown name: 비서 -> biseo. Names with no letters we can spell give "bot". */
export function slug(label: string) {
  const spelled = [...label.normalize('NFC')].map(ch => {
    const code = ch.codePointAt(0)! - 0xac00
    if (code < 0 || code >= 11172) return ch
    return ONSET[Math.floor(code / 588)] + VOWEL[Math.floor(code % 588 / 28)] + CODA[code % 28]
  }).join('')
  const id = spelled.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .slice(0, 22).replace(/^-+|-+$/g, '')
  return !id || id.startsWith('auto-') ? `bot${id && '-' + id}`.slice(0, 22) : id
}
