import {h, Fragment} from 'preact';

// Reuse Preact's VNode factory for App Home's compiled JSX.
function jsx(type, props, key) {
  return h(type, {...props, key});
}

export {jsx, jsx as jsxs, Fragment};
