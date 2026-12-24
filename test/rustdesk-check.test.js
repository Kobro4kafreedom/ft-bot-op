const { test } = require('node:test')
const assert = require('node:assert/strict')
const { PNG } = require('pngjs')
const { createRustDeskCheck, parseId, statusCrop } = require('../src/rustdeskCheck')

test('RustDesk принимает только один числовой ID', () => {
  assert.equal(parseId('123 456 789'), '123456789')
  assert.equal(parseId('1234567890'), '1234567890')
  for (const value of ['123456789 987654321', '123456789; id', '10.0.0.1', '--password', '', '123']) {
    assert.equal(parseId(value), null)
  }
})

test('проверка без готового клиента возвращает явное сообщение', async () => {
  const checker = createRustDeskCheck({})
  assert.match((await checker.check('123456789')).error, /не настроена/)
  assert.match((await checker.check('abc')).error, /числовой ID/)
})

const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'
function words (text, line = 1, top = 10) {
  return text.split(' ').map((word, i) => ['5', '1', '1', '1', line, i + 1, 10 + i * 22, top, 20, 10, '95', word].join('\t'))
}

test('распознаётся только сообщение об ожидаемом подключении или ошибке, PNG обрезается по тексту', () => {
  const image = new PNG({ width: 300, height: 100 })
  image.data.fill(255)
  const png = PNG.sync.write(image)
  for (const [phrase, expected] of [['Password Required', 'ready'], ['ID does not exist', 'unavailable'], ['Connection failed', 'error']]) {
    const result = statusCrop(png, [header, ...words(phrase), ...words('Other desktop contents', 2, 70)].join('\n'))
    assert.equal(result.status, expected)
    const crop = PNG.sync.read(result.png)
    assert.equal(crop.height, 10)
    assert.ok(crop.width < image.width)
  }
  assert.equal(statusCrop(png, [header, ...words('Connecting'), ...words('Other desktop contents', 2, 70)].join('\n')), null)
  const unavailable = statusCrop(png, [header, ...words('Connection Error'), ...words('ID does not exist', 2, 30)].join('\n'))
  assert.equal(unavailable.status, 'unavailable')
  const wait = statusCrop(png, [header, ...words('Подождите, пока', 1, 10), ...words('удалённая сторона примет', 2, 30), ...words('ваш запрос на сеанс...', 3, 50)].join('\n'))
  assert.equal(wait.status, 'ready')
})
