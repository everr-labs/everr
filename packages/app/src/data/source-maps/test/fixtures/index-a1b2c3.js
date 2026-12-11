function n(r,e){if(e===0)throw new Error("cannot average an \
empty list");return r/e}function o(r){let e=0;for(let s of r)
e+=s;return e}function a(r){return n(o(r.values),r.values.length)}function t(r){
return r.map(e=>`${e.sensor}: ${a(e).toFixed(2)}`)}var u=[{sensor:"kitchen",values:[21.5,22.1,21.9]},{sensor:"g\
arage",values:[]}];function i(){return t(u).join(`
`)}try{console.log(i())}catch(r){console.log(r.stack)}export{i as render};
//# sourceMappingURL=index-a1b2c3.js.map
