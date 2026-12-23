const parser = require('@apidevtools/swagger-parser');

parser.validate(require('./openapi')).then(spec => {
  console.log('OpenAPI validated:', Object.keys(spec.paths).length, 'paths');
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
