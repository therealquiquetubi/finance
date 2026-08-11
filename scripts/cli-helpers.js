export function readEmailArgument(argv = process.argv.slice(2)) {
  const index = argv.indexOf('--email')
  const email = index >= 0 ? argv[index + 1] : undefined
  if (!email || email.startsWith('--')) {
    throw new Error('Usage requires --email owner@example.com')
  }
  return email
}

export function readHidden(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stdin.setRawMode) {
    throw new Error('Password entry requires an interactive terminal')
  }

  return new Promise((resolve, reject) => {
    let value = ''
    const stdin = process.stdin

    const cleanup = () => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
    }

    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\u0003') {
          cleanup()
          reject(new Error('Cancelled'))
          return
        }
        if (character === '\r' || character === '\n') {
          cleanup()
          resolve(value)
          return
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (character >= ' ') value += character
      }
    }

    process.stdout.write(prompt)
    stdin.setEncoding('utf8')
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

export async function readConfirmedPassword() {
  const password = await readHidden('Password: ')
  const confirmation = await readHidden('Confirm password: ')
  if (password !== confirmation) throw new Error('Passwords do not match')
  return password
}
