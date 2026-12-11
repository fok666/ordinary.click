// CloudFront Function (cloudfront-js-2.0), viewer-request on the default behavior.
// /admin -> 301 /admin/; /admin/ -> /admin/index.html; everything else unchanged.
function handler(event) {
  var request = event.request;
  if (request.uri === '/admin') {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: '/admin/' } },
    };
  }
  if (request.uri === '/admin/') {
    request.uri = '/admin/index.html';
  }
  return request;
}
