// Hostinger loads its startup file with require(); the API initializes asynchronously.
void import('./dist/server.js').catch((error) => {
  console.error(error)
  process.exit(1)
})
