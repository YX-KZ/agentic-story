"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // src/lib/ink/ink-full.mjs
  var t = class {
    constructor() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null, e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : [], n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2], i2 = arguments.length > 3 && void 0 !== arguments[3] ? arguments[3] : null, r2 = arguments.length > 4 && void 0 !== arguments[4] ? arguments[4] : null;
      this.sourceFilename = t5, this.pluginNames = e2, this.countAllVisits = n2, this.errorHandler = i2, this.fileHandler = r2;
    }
  };
  var e = class {
    constructor(t5, e2, n2) {
      this.length = t5, this.debugMetadata = e2, this.text = n2;
    }
  };
  var n;
  !(function(t5) {
    t5[t5.Author = 0] = "Author", t5[t5.Warning = 1] = "Warning", t5[t5.Error = 2] = "Error";
  })(n || (n = {}));
  var i = class {
    constructor() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null, e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null;
      this.identifier = t5, this.isByReference = e2, this.isDivertTarget = n2;
    }
    get typeName() {
      return "Argument";
    }
  };
  function r(t5, e2) {
    return t5 instanceof e2 ? h(t5) : null;
  }
  function s(t5, e2) {
    if (t5 instanceof e2) return h(t5);
    throw new Error(`${t5} is not of type ${e2}`);
  }
  function a(t5) {
    return t5.hasValidName && t5.name ? t5 : null;
  }
  function o(t5) {
    return void 0 === t5 ? null : t5;
  }
  function l(t5) {
    return "object" == typeof t5 && "function" == typeof t5.Equals;
  }
  function h(t5, e2) {
    return t5;
  }
  function u(t5) {
    return null != t5;
  }
  var c = class {
    constructor() {
      var t5 = this;
      this._alreadyHadError = false, this._alreadyHadWarning = false, this._debugMetadata = null, this._runtimeObject = null, this.content = [], this.parent = null, this.GetType = () => this.typeName, this.AddContent = (t6) => {
        null === this.content && (this.content = []);
        const e2 = Array.isArray(t6) ? t6 : [t6];
        for (const t7 of e2) t7.hasOwnProperty("parent") && (t7.parent = this), this.content.push(t7);
        return Array.isArray(t6) ? void 0 : t6;
      }, this.InsertContent = (t6, e2) => (null === this.content && (this.content = []), e2.parent = this, this.content.splice(t6, 0, e2), e2), this.Find = (e2) => function() {
        let n2 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null, i2 = r(t5, e2);
        if (null !== i2 && (null === n2 || true === n2(i2))) return i2;
        if (null === t5.content) return null;
        for (const i3 of t5.content) {
          let t6 = i3.Find && i3.Find(e2)(n2);
          if (t6) return t6;
        }
        return null;
      }, this.FindAll = (t6) => (e2, n2) => {
        const i2 = Array.isArray(n2) ? n2 : [], s2 = r(this, t6);
        if (null === s2 || e2 && true !== e2(s2) || i2.push(s2), null === this.content) return [];
        for (const n3 of this.content) n3.FindAll && n3.FindAll(t6)(e2, i2);
        return i2;
      }, this.Warning = function(e2) {
        let n2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null;
        t5.Error(e2, n2, true);
      };
    }
    get debugMetadata() {
      return null === this._debugMetadata && this.parent ? this.parent.debugMetadata : this._debugMetadata;
    }
    set debugMetadata(t5) {
      this._debugMetadata = t5;
    }
    get hasOwnDebugMetadata() {
      return Boolean(this.debugMetadata);
    }
    get typeName() {
      return "ParsedObject";
    }
    get story() {
      let t5 = this;
      for (; t5.parent; ) t5 = t5.parent;
      return t5;
    }
    get runtimeObject() {
      return this._runtimeObject || (this._runtimeObject = this.GenerateRuntimeObject(), this._runtimeObject && (this._runtimeObject.debugMetadata = this.debugMetadata)), this._runtimeObject;
    }
    set runtimeObject(t5) {
      this._runtimeObject = t5;
    }
    get runtimePath() {
      if (!this.runtimeObject.path) throw new Error();
      return this.runtimeObject.path;
    }
    get containerForCounting() {
      return this.runtimeObject;
    }
    get ancestry() {
      let t5 = [], e2 = this.parent;
      for (; e2; ) t5.push(e2), e2 = e2.parent;
      return t5 = t5.reverse(), t5;
    }
    ResolveReferences(t5) {
      if (null !== this.content) for (const e2 of this.content) e2.ResolveReferences(t5);
    }
    Error(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      if (null === e2 && (e2 = this), !(e2._alreadyHadError && !n2 || e2._alreadyHadWarning && n2)) {
        if (!this.parent) throw new Error(`No parent object to send error to: ${t5}`);
        this.parent.Error(t5, e2, n2), n2 ? e2._alreadyHadWarning = true : e2._alreadyHadError = true;
      }
    }
  };
  var d = class extends c {
    constructor(t5) {
      super(), this.warningMessage = t5, this.GenerateRuntimeObject = () => (this.Warning(this.warningMessage), null);
    }
    get typeName() {
      return "AuthorWarning";
    }
  };
  var p = class t2 {
    constructor() {
      if (this._components = [], this._componentsString = null, this._isRelative = false, "string" == typeof arguments[0]) {
        let t5 = arguments[0];
        this.componentsString = t5;
      } else if (arguments[0] instanceof t2.Component && arguments[1] instanceof t2) {
        let t5 = arguments[0], e2 = arguments[1];
        this._components.push(t5), this._components = this._components.concat(e2._components);
      } else if (arguments[0] instanceof Array) {
        let t5 = arguments[0], e2 = !!arguments[1];
        this._components = this._components.concat(t5), this._isRelative = e2;
      }
    }
    get isRelative() {
      return this._isRelative;
    }
    get componentCount() {
      return this._components.length;
    }
    get head() {
      return this._components.length > 0 ? this._components[0] : null;
    }
    get tail() {
      if (this._components.length >= 2) {
        let e2 = this._components.slice(1, this._components.length);
        return new t2(e2);
      }
      return t2.self;
    }
    get length() {
      return this._components.length;
    }
    get lastComponent() {
      let t5 = this._components.length - 1;
      return t5 >= 0 ? this._components[t5] : null;
    }
    get containsNamedComponent() {
      for (let t5 = 0, e2 = this._components.length; t5 < e2; t5++) if (!this._components[t5].isIndex) return true;
      return false;
    }
    static get self() {
      let e2 = new t2();
      return e2._isRelative = true, e2;
    }
    GetComponent(t5) {
      return this._components[t5];
    }
    PathByAppendingPath(e2) {
      let n2 = new t2(), i2 = 0;
      for (let t5 = 0; t5 < e2._components.length && e2._components[t5].isParent; ++t5) i2++;
      for (let t5 = 0; t5 < this._components.length - i2; ++t5) n2._components.push(this._components[t5]);
      for (let t5 = i2; t5 < e2._components.length; ++t5) n2._components.push(e2._components[t5]);
      return n2;
    }
    get componentsString() {
      return null == this._componentsString && (this._componentsString = this._components.join("."), this.isRelative && (this._componentsString = "." + this._componentsString)), this._componentsString;
    }
    set componentsString(e2) {
      if (this._components.length = 0, this._componentsString = e2, null == this._componentsString || "" == this._componentsString) return;
      "." == this._componentsString[0] && (this._isRelative = true, this._componentsString = this._componentsString.substring(1));
      let n2 = this._componentsString.split(".");
      for (let e3 of n2) /^(\-|\+)?([0-9]+|Infinity)$/.test(e3) ? this._components.push(new t2.Component(parseInt(e3))) : this._components.push(new t2.Component(e3));
    }
    toString() {
      return this.componentsString;
    }
    Equals(t5) {
      if (null == t5) return false;
      if (t5._components.length != this._components.length) return false;
      if (t5.isRelative != this.isRelative) return false;
      for (let e2 = 0, n2 = t5._components.length; e2 < n2; e2++) if (!t5._components[e2].Equals(this._components[e2])) return false;
      return true;
    }
    PathByAppendingComponent(e2) {
      let n2 = new t2();
      return n2._components.push(...this._components), n2._components.push(e2), n2;
    }
  };
  var m;
  var f;
  var g;
  p.parentId = "^", (function(t5) {
    class e2 {
      constructor(t6) {
        this.index = -1, this.name = null, "string" == typeof t6 ? this.name = t6 : this.index = t6;
      }
      get isIndex() {
        return this.index >= 0;
      }
      get isParent() {
        return this.name == t5.parentId;
      }
      static ToParent() {
        return new e2(t5.parentId);
      }
      toString() {
        return this.isIndex ? this.index.toString() : this.name;
      }
      Equals(t6) {
        return null != t6 && t6.isIndex == this.isIndex && (this.isIndex ? this.index == t6.index : this.name == t6.name);
      }
    }
    t5.Component = e2;
  })(p || (p = {})), (function(t5) {
    function e2(t6, e3) {
      if (!t6) throw void 0 !== e3 && console.warn(e3), console.trace && console.trace(), new Error("");
    }
    t5.AssertType = function(t6, n2, i2) {
      e2(t6 instanceof n2, i2);
    }, t5.Assert = e2;
  })(m || (m = {}));
  var C = class extends Error {
  };
  function v(t5) {
    throw new C(`${t5} is null or undefined`);
  }
  var S = class {
    constructor() {
      this.parent = null, this._debugMetadata = null, this._path = null;
    }
    get debugMetadata() {
      return null === this._debugMetadata && this.parent ? this.parent.debugMetadata : this._debugMetadata;
    }
    set debugMetadata(t5) {
      this._debugMetadata = t5;
    }
    get ownDebugMetadata() {
      return this._debugMetadata;
    }
    DebugLineNumberOfPath(t5) {
      if (null === t5) return null;
      let e2 = this.rootContentContainer;
      if (e2) {
        let n2 = e2.ContentAtPath(t5).obj;
        if (n2) {
          let t6 = n2.debugMetadata;
          if (null !== t6) return t6.startLineNumber;
        }
      }
      return null;
    }
    get path() {
      if (null == this._path) if (null == this.parent) this._path = new p();
      else {
        let t5 = [], e2 = this, n2 = r(e2.parent, k);
        for (; null !== n2; ) {
          let i2 = a(e2);
          if (null != i2 && i2.hasValidName) {
            if (null === i2.name) return v("namedChild.name");
            t5.unshift(new p.Component(i2.name));
          } else t5.unshift(new p.Component(n2.content.indexOf(e2)));
          e2 = n2, n2 = r(n2.parent, k);
        }
        this._path = new p(t5);
      }
      return this._path;
    }
    ResolvePath(t5) {
      if (null === t5) return v("path");
      if (t5.isRelative) {
        let e2 = r(this, k);
        return null === e2 && (m.Assert(null !== this.parent, "Can't resolve relative path because we don't have a parent"), e2 = r(this.parent, k), m.Assert(null !== e2, "Expected parent to be a container"), m.Assert(t5.GetComponent(0).isParent), t5 = t5.tail), null === e2 ? v("nearestContainer") : e2.ContentAtPath(t5);
      }
      {
        let e2 = this.rootContentContainer;
        return null === e2 ? v("contentContainer") : e2.ContentAtPath(t5);
      }
    }
    ConvertPathToRelative(t5) {
      let e2 = this.path, n2 = Math.min(t5.length, e2.length), i2 = -1;
      for (let r3 = 0; r3 < n2; ++r3) {
        let n3 = e2.GetComponent(r3), s3 = t5.GetComponent(r3);
        if (!n3.Equals(s3)) break;
        i2 = r3;
      }
      if (-1 == i2) return t5;
      let r2 = e2.componentCount - 1 - i2, s2 = [];
      for (let t6 = 0; t6 < r2; ++t6) s2.push(p.Component.ToParent());
      for (let e3 = i2 + 1; e3 < t5.componentCount; ++e3) s2.push(t5.GetComponent(e3));
      return new p(s2, true);
    }
    CompactPathString(t5) {
      let e2 = null, n2 = null;
      if (t5.isRelative) n2 = t5.componentsString, e2 = this.path.PathByAppendingPath(t5).componentsString;
      else {
        n2 = this.ConvertPathToRelative(t5).componentsString, e2 = t5.componentsString;
      }
      return n2.length < e2.length ? n2 : e2;
    }
    get rootContentContainer() {
      let t5 = this;
      for (; t5.parent; ) t5 = t5.parent;
      return r(t5, k);
    }
    Copy() {
      throw Error("Not Implemented: Doesn't support copying");
    }
    SetChild(t5, e2, n2) {
      t5[e2] && (t5[e2] = null), t5[e2] = n2, t5[e2] && (t5[e2].parent = this);
    }
    Equals(t5) {
      return t5 === this;
    }
  };
  var y = class {
    constructor(t5) {
      t5 = void 0 !== t5 ? t5.toString() : "", this.string = t5;
    }
    get Length() {
      return this.string.length;
    }
    Append(t5) {
      null !== t5 && (this.string += t5);
    }
    AppendLine(t5) {
      void 0 !== t5 && this.Append(t5), this.string += "\n";
    }
    AppendFormat(t5) {
      for (var e2 = arguments.length, n2 = new Array(e2 > 1 ? e2 - 1 : 0), i2 = 1; i2 < e2; i2++) n2[i2 - 1] = arguments[i2];
      this.string += t5.replace(/{(\d+)}/g, ((t6, e3) => void 0 !== n2[e3] ? n2[e3] : t6));
    }
    toString() {
      return this.string;
    }
    Clear() {
      this.string = "";
    }
  };
  var b = class _b {
    constructor() {
      if (this.originName = null, this.itemName = null, void 0 !== arguments[1]) {
        let t5 = arguments[0], e2 = arguments[1];
        this.originName = t5, this.itemName = e2;
      } else if (arguments[0]) {
        let t5 = arguments[0].toString().split(".");
        this.originName = t5[0], this.itemName = t5[1];
      }
    }
    static get Null() {
      return new _b(null, null);
    }
    get isNull() {
      return null == this.originName && null == this.itemName;
    }
    get fullName() {
      return (null !== this.originName ? this.originName : "?") + "." + this.itemName;
    }
    toString() {
      return this.fullName;
    }
    Equals(t5) {
      if (t5 instanceof _b) {
        let e2 = t5;
        return e2.itemName == this.itemName && e2.originName == this.originName;
      }
      return false;
    }
    copy() {
      return new _b(this.originName, this.itemName);
    }
    serialized() {
      return JSON.stringify({ originName: this.originName, itemName: this.itemName });
    }
    static fromSerializedKey(t5) {
      let e2 = JSON.parse(t5);
      if (!_b.isLikeInkListItem(e2)) return _b.Null;
      let n2 = e2;
      return new _b(n2.originName, n2.itemName);
    }
    static isLikeInkListItem(t5) {
      return "object" == typeof t5 && (!(!t5.hasOwnProperty("originName") || !t5.hasOwnProperty("itemName")) && (("string" == typeof t5.originName || null === typeof t5.originName) && ("string" == typeof t5.itemName || null === typeof t5.itemName)));
    }
  };
  var w = class _w extends Map {
    constructor() {
      if (super(arguments[0] instanceof _w ? arguments[0] : []), this.origins = null, this._originNames = [], arguments[0] instanceof _w) {
        let t5 = arguments[0], e2 = t5.originNames;
        null !== e2 && (this._originNames = e2.slice()), null !== t5.origins && (this.origins = t5.origins.slice());
      } else if ("string" == typeof arguments[0]) {
        let t5 = arguments[0], e2 = arguments[1];
        if (this.SetInitialOriginName(t5), null === e2.listDefinitions) return v("originStory.listDefinitions");
        let n2 = e2.listDefinitions.TryListGetDefinition(t5, null);
        if (!n2.exists) throw new Error("InkList origin could not be found in story when constructing new list: " + t5);
        if (null === n2.result) return v("def.result");
        this.origins = [n2.result];
      } else if ("object" == typeof arguments[0] && arguments[0].hasOwnProperty("Key") && arguments[0].hasOwnProperty("Value")) {
        let t5 = arguments[0];
        this.Add(t5.Key, t5.Value);
      }
    }
    static FromString(t5, e2) {
      var n2;
      if (null == t5 || "" == t5) return new _w();
      let i2 = null === (n2 = e2.listDefinitions) || void 0 === n2 ? void 0 : n2.FindSingleItemListWithName(t5);
      if (i2) return null === i2.value ? v("listValue.value") : new _w(i2.value);
      throw new Error("Could not find the InkListItem from the string '" + t5 + "' to create an InkList because it doesn't exist in the original list definition in ink.");
    }
    AddItem(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null;
      if (t5 instanceof b) {
        let e3 = t5;
        if (null == e3.originName) return void this.AddItem(e3.itemName);
        if (null === this.origins) return v("this.origins");
        for (let t6 of this.origins) if (t6.name == e3.originName) {
          let n2 = t6.TryGetValueForItem(e3, 0);
          if (n2.exists) return void this.Add(e3, n2.result);
          throw new Error("Could not add the item " + e3 + " to this list because it doesn't exist in the original list definition in ink.");
        }
        throw new Error("Failed to add item to list because the item was from a new list definition that wasn't previously known to this list. Only items from previously known lists can be used, so that the int value can be found.");
      }
      if (null !== t5) {
        let n2 = t5, i2 = null;
        if (null === this.origins) return v("this.origins");
        for (let t6 of this.origins) {
          if (null === n2) return v("itemName");
          if (t6.ContainsItemWithName(n2)) {
            if (null != i2) throw new Error("Could not add the item " + n2 + " to this list because it could come from either " + t6.name + " or " + i2.name);
            i2 = t6;
          }
        }
        if (null == i2) {
          if (null == e2) throw new Error("Could not add the item " + n2 + " to this list because it isn't known to any list definitions previously associated with this list.");
          {
            let t6 = _w.FromString(n2, e2).orderedItems[0];
            this.Add(t6.Key, t6.Value);
          }
        } else {
          let t6 = new b(i2.name, n2), e3 = i2.ValueForItem(t6);
          this.Add(t6, e3);
        }
      }
    }
    ContainsItemNamed(t5) {
      for (let [e2] of this) {
        if (b.fromSerializedKey(e2).itemName == t5) return true;
      }
      return false;
    }
    ContainsKey(t5) {
      return this.has(t5.serialized());
    }
    Add(t5, e2) {
      let n2 = t5.serialized();
      if (this.has(n2)) throw new Error(`The Map already contains an entry for ${t5}`);
      this.set(n2, e2);
    }
    Remove(t5) {
      return this.delete(t5.serialized());
    }
    get Count() {
      return this.size;
    }
    get originOfMaxItem() {
      if (null == this.origins) return null;
      let t5 = this.maxItem.Key.originName, e2 = null;
      return this.origins.every(((n2) => n2.name != t5 || (e2 = n2, false))), e2;
    }
    get originNames() {
      if (this.Count > 0) {
        null == this._originNames && this.Count > 0 ? this._originNames = [] : (this._originNames || (this._originNames = []), this._originNames.length = 0);
        for (let [t5] of this) {
          let e2 = b.fromSerializedKey(t5);
          if (null === e2.originName) return v("item.originName");
          this._originNames.push(e2.originName);
        }
      }
      return this._originNames;
    }
    SetInitialOriginName(t5) {
      this._originNames = [t5];
    }
    SetInitialOriginNames(t5) {
      this._originNames = null == t5 ? null : t5.slice();
    }
    get maxItem() {
      let t5 = { Key: b.Null, Value: 0 };
      for (let [e2, n2] of this) {
        let i2 = b.fromSerializedKey(e2);
        (t5.Key.isNull || n2 > t5.Value) && (t5 = { Key: i2, Value: n2 });
      }
      return t5;
    }
    get minItem() {
      let t5 = { Key: b.Null, Value: 0 };
      for (let [e2, n2] of this) {
        let i2 = b.fromSerializedKey(e2);
        (t5.Key.isNull || n2 < t5.Value) && (t5 = { Key: i2, Value: n2 });
      }
      return t5;
    }
    get inverse() {
      let t5 = new _w();
      if (null != this.origins) for (let e2 of this.origins) for (let [n2, i2] of e2.items) {
        let e3 = b.fromSerializedKey(n2);
        this.ContainsKey(e3) || t5.Add(e3, i2);
      }
      return t5;
    }
    get all() {
      let t5 = new _w();
      if (null != this.origins) for (let e2 of this.origins) for (let [n2, i2] of e2.items) {
        let e3 = b.fromSerializedKey(n2);
        t5.set(e3.serialized(), i2);
      }
      return t5;
    }
    Union(t5) {
      let e2 = new _w(this);
      for (let [n2, i2] of t5) e2.set(n2, i2);
      return e2;
    }
    Intersect(t5) {
      let e2 = new _w();
      for (let [n2, i2] of this) t5.has(n2) && e2.set(n2, i2);
      return e2;
    }
    HasIntersection(t5) {
      for (let [e2] of this) if (t5.has(e2)) return true;
      return false;
    }
    Without(t5) {
      let e2 = new _w(this);
      for (let [n2] of t5) e2.delete(n2);
      return e2;
    }
    Contains(t5) {
      if ("string" == typeof t5) return this.ContainsItemNamed(t5);
      const e2 = t5;
      if (0 == e2.size || 0 == this.size) return false;
      for (let [t6] of e2) if (!this.has(t6)) return false;
      return true;
    }
    GreaterThan(t5) {
      return 0 != this.Count && (0 == t5.Count || this.minItem.Value > t5.maxItem.Value);
    }
    GreaterThanOrEquals(t5) {
      return 0 != this.Count && (0 == t5.Count || this.minItem.Value >= t5.minItem.Value && this.maxItem.Value >= t5.maxItem.Value);
    }
    LessThan(t5) {
      return 0 != t5.Count && (0 == this.Count || this.maxItem.Value < t5.minItem.Value);
    }
    LessThanOrEquals(t5) {
      return 0 != t5.Count && (0 == this.Count || this.maxItem.Value <= t5.maxItem.Value && this.minItem.Value <= t5.minItem.Value);
    }
    MaxAsList() {
      return this.Count > 0 ? new _w(this.maxItem) : new _w();
    }
    MinAsList() {
      return this.Count > 0 ? new _w(this.minItem) : new _w();
    }
    ListWithSubRange(t5, e2) {
      if (0 == this.Count) return new _w();
      let n2 = this.orderedItems, i2 = 0, r2 = Number.MAX_SAFE_INTEGER;
      Number.isInteger(t5) ? i2 = t5 : t5 instanceof _w && t5.Count > 0 && (i2 = t5.minItem.Value), Number.isInteger(e2) ? r2 = e2 : e2 instanceof _w && e2.Count > 0 && (r2 = e2.maxItem.Value);
      let s2 = new _w();
      s2.SetInitialOriginNames(this.originNames);
      for (let t6 of n2) t6.Value >= i2 && t6.Value <= r2 && s2.Add(t6.Key, t6.Value);
      return s2;
    }
    Equals(t5) {
      if (t5 instanceof _w == false) return false;
      if (t5.Count != this.Count) return false;
      for (let [e2] of this) if (!t5.has(e2)) return false;
      return true;
    }
    get orderedItems() {
      let t5 = new Array();
      for (let [e2, n2] of this) {
        let i2 = b.fromSerializedKey(e2);
        t5.push({ Key: i2, Value: n2 });
      }
      return t5.sort(((t6, e2) => null === t6.Key.originName ? v("x.Key.originName") : null === e2.Key.originName ? v("y.Key.originName") : t6.Value == e2.Value ? t6.Key.originName.localeCompare(e2.Key.originName) : t6.Value < e2.Value ? -1 : t6.Value > e2.Value ? 1 : 0)), t5;
    }
    get singleItem() {
      for (let t5 of this.orderedItems) return t5.Key;
      return null;
    }
    toString() {
      let t5 = this.orderedItems, e2 = new y();
      for (let n2 = 0; n2 < t5.length; n2++) {
        n2 > 0 && e2.Append(", ");
        let i2 = t5[n2].Key;
        if (null === i2.itemName) return v("item.itemName");
        e2.Append(i2.itemName);
      }
      return e2.toString();
    }
    valueOf() {
      return NaN;
    }
  };
  var _ = class extends Error {
    constructor(t5) {
      super(t5), this.useEndLineNumber = false, this.message = t5, this.name = "StoryException";
    }
  };
  function E(t5, e2, n2) {
    if (null === t5) return { result: n2, exists: false };
    let i2 = t5.get(e2);
    return void 0 === i2 ? { result: n2, exists: false } : { result: i2, exists: true };
  }
  var T = class _T extends S {
    static Create(t5, e2) {
      if (e2) {
        if (e2 === f.Int && Number.isInteger(Number(t5))) return new P(Number(t5));
        if (e2 === f.Float && !isNaN(t5)) return new N(Number(t5));
      }
      return "boolean" == typeof t5 ? new x(Boolean(t5)) : "string" == typeof t5 ? new O(String(t5)) : Number.isInteger(Number(t5)) ? new P(Number(t5)) : isNaN(t5) ? t5 instanceof p ? new I(s(t5, p)) : t5 instanceof w ? new W(s(t5, w)) : null : new N(Number(t5));
    }
    Copy() {
      return s(_T.Create(this.valueObject), S);
    }
    BadCastException(t5) {
      return new _("Can't cast " + this.valueObject + " from " + this.valueType + " to " + t5);
    }
  };
  var A = class extends T {
    constructor(t5) {
      super(), this.value = t5;
    }
    get valueObject() {
      return this.value;
    }
    toString() {
      return null === this.value ? v("Value.value") : this.value.toString();
    }
  };
  var x = class extends A {
    constructor(t5) {
      super(t5 || false);
    }
    get isTruthy() {
      return Boolean(this.value);
    }
    get valueType() {
      return f.Bool;
    }
    Cast(t5) {
      if (null === this.value) return v("Value.value");
      if (t5 == this.valueType) return this;
      if (t5 == f.Int) return new P(this.value ? 1 : 0);
      if (t5 == f.Float) return new N(this.value ? 1 : 0);
      if (t5 == f.String) return new O(this.value ? "true" : "false");
      throw this.BadCastException(t5);
    }
    toString() {
      return this.value ? "true" : "false";
    }
  };
  var P = class extends A {
    constructor(t5) {
      super(t5 || 0);
    }
    get isTruthy() {
      return 0 != this.value;
    }
    get valueType() {
      return f.Int;
    }
    Cast(t5) {
      if (null === this.value) return v("Value.value");
      if (t5 == this.valueType) return this;
      if (t5 == f.Bool) return new x(0 !== this.value);
      if (t5 == f.Float) return new N(this.value);
      if (t5 == f.String) return new O("" + this.value);
      throw this.BadCastException(t5);
    }
  };
  var N = class extends A {
    constructor(t5) {
      super(t5 || 0);
    }
    get isTruthy() {
      return 0 != this.value;
    }
    get valueType() {
      return f.Float;
    }
    Cast(t5) {
      if (null === this.value) return v("Value.value");
      if (t5 == this.valueType) return this;
      if (t5 == f.Bool) return new x(0 !== this.value);
      if (t5 == f.Int) return new P(this.value);
      if (t5 == f.String) return new O("" + this.value);
      throw this.BadCastException(t5);
    }
  };
  var O = class extends A {
    constructor(t5) {
      if (super(t5 || ""), this._isNewline = "\n" == this.value, this._isInlineWhitespace = true, null === this.value) return v("Value.value");
      this.value.length > 0 && this.value.split("").every(((t6) => " " == t6 || "	" == t6 || (this._isInlineWhitespace = false, false)));
    }
    get valueType() {
      return f.String;
    }
    get isTruthy() {
      return null === this.value ? v("Value.value") : this.value.length > 0;
    }
    get isNewline() {
      return this._isNewline;
    }
    get isInlineWhitespace() {
      return this._isInlineWhitespace;
    }
    get isNonWhitespace() {
      return !this.isNewline && !this.isInlineWhitespace;
    }
    Cast(t5) {
      if (t5 == this.valueType) return this;
      if (t5 == f.Int) {
        let e2 = (function(t6) {
          let e3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : 0, n2 = parseInt(t6);
          return Number.isNaN(n2) ? { result: e3, exists: false } : { result: n2, exists: true };
        })(this.value);
        if (e2.exists) return new P(e2.result);
        throw this.BadCastException(t5);
      }
      if (t5 == f.Float) {
        let e2 = (function(t6) {
          let e3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : 0, n2 = parseFloat(t6);
          return Number.isNaN(n2) ? { result: e3, exists: false } : { result: n2, exists: true };
        })(this.value);
        if (e2.exists) return new N(e2.result);
        throw this.BadCastException(t5);
      }
      throw this.BadCastException(t5);
    }
  };
  var I = class extends A {
    constructor() {
      super(arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null);
    }
    get valueType() {
      return f.DivertTarget;
    }
    get targetPath() {
      return null === this.value ? v("Value.value") : this.value;
    }
    set targetPath(t5) {
      this.value = t5;
    }
    get isTruthy() {
      throw new Error("Shouldn't be checking the truthiness of a divert target");
    }
    Cast(t5) {
      if (t5 == this.valueType) return this;
      throw this.BadCastException(t5);
    }
    toString() {
      return "DivertTargetValue(" + this.targetPath + ")";
    }
  };
  var F = class _F extends A {
    constructor(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1;
      super(t5), this._contextIndex = e2;
    }
    get contextIndex() {
      return this._contextIndex;
    }
    set contextIndex(t5) {
      this._contextIndex = t5;
    }
    get variableName() {
      return null === this.value ? v("Value.value") : this.value;
    }
    set variableName(t5) {
      this.value = t5;
    }
    get valueType() {
      return f.VariablePointer;
    }
    get isTruthy() {
      throw new Error("Shouldn't be checking the truthiness of a variable pointer");
    }
    Cast(t5) {
      if (t5 == this.valueType) return this;
      throw this.BadCastException(t5);
    }
    toString() {
      return "VariablePointerValue(" + this.variableName + ")";
    }
    Copy() {
      return new _F(this.variableName, this.contextIndex);
    }
  };
  var W = class _W extends A {
    get isTruthy() {
      return null === this.value ? v("this.value") : this.value.Count > 0;
    }
    get valueType() {
      return f.List;
    }
    Cast(t5) {
      if (null === this.value) return v("Value.value");
      if (t5 == f.Int) {
        let t6 = this.value.maxItem;
        return t6.Key.isNull ? new P(0) : new P(t6.Value);
      }
      if (t5 == f.Float) {
        let t6 = this.value.maxItem;
        return t6.Key.isNull ? new N(0) : new N(t6.Value);
      }
      if (t5 == f.String) {
        let t6 = this.value.maxItem;
        return t6.Key.isNull ? new O("") : new O(t6.Key.toString());
      }
      if (t5 == this.valueType) return this;
      throw this.BadCastException(t5);
    }
    constructor(t5, e2) {
      super(null), t5 || e2 ? t5 instanceof w ? this.value = new w(t5) : t5 instanceof b && "number" == typeof e2 && (this.value = new w({ Key: t5, Value: e2 })) : this.value = new w();
    }
    static RetainListOriginsForAssignment(t5, e2) {
      let n2 = r(t5, _W), i2 = r(e2, _W);
      return i2 && null === i2.value ? v("newList.value") : n2 && null === n2.value ? v("oldList.value") : void (n2 && i2 && 0 == i2.value.Count && i2.value.SetInitialOriginNames(n2.value.originNames));
    }
  };
  !(function(t5) {
    t5[t5.Bool = -1] = "Bool", t5[t5.Int = 0] = "Int", t5[t5.Float = 1] = "Float", t5[t5.List = 2] = "List", t5[t5.String = 3] = "String", t5[t5.DivertTarget = 4] = "DivertTarget", t5[t5.VariablePointer = 5] = "VariablePointer";
  })(f || (f = {}));
  var R = class _R {
    constructor() {
      this.obj = null, this.approximate = false;
    }
    get correctObj() {
      return this.approximate ? null : this.obj;
    }
    get container() {
      return this.obj instanceof k ? this.obj : null;
    }
    copy() {
      let t5 = new _R();
      return t5.obj = this.obj, t5.approximate = this.approximate, t5;
    }
  };
  var k = class _k extends S {
    constructor() {
      super(...arguments), this.name = null, this._content = [], this.namedContent = /* @__PURE__ */ new Map(), this.visitsShouldBeCounted = false, this.turnIndexShouldBeCounted = false, this.countingAtStartOnly = false, this._pathToFirstLeafContent = null;
    }
    get hasValidName() {
      return null != this.name && this.name.length > 0;
    }
    get content() {
      return this._content;
    }
    set content(t5) {
      this.AddContent(t5);
    }
    get namedOnlyContent() {
      let t5 = /* @__PURE__ */ new Map();
      for (let [e2, n2] of this.namedContent) {
        let i2 = s(n2, S);
        t5.set(e2, i2);
      }
      for (let e2 of this.content) {
        let n2 = a(e2);
        null != n2 && n2.hasValidName && t5.delete(n2.name);
      }
      return 0 == t5.size && (t5 = null), t5;
    }
    set namedOnlyContent(t5) {
      let e2 = this.namedOnlyContent;
      if (null != e2) for (let [t6] of e2) this.namedContent.delete(t6);
      if (null != t5) for (let [, e3] of t5) {
        let t6 = a(e3);
        null != t6 && this.AddToNamedContentOnly(t6);
      }
    }
    get countFlags() {
      let t5 = 0;
      return this.visitsShouldBeCounted && (t5 |= _k.CountFlags.Visits), this.turnIndexShouldBeCounted && (t5 |= _k.CountFlags.Turns), this.countingAtStartOnly && (t5 |= _k.CountFlags.CountStartOnly), t5 == _k.CountFlags.CountStartOnly && (t5 = 0), t5;
    }
    set countFlags(t5) {
      let e2 = t5;
      (e2 & _k.CountFlags.Visits) > 0 && (this.visitsShouldBeCounted = true), (e2 & _k.CountFlags.Turns) > 0 && (this.turnIndexShouldBeCounted = true), (e2 & _k.CountFlags.CountStartOnly) > 0 && (this.countingAtStartOnly = true);
    }
    get pathToFirstLeafContent() {
      return null == this._pathToFirstLeafContent && (this._pathToFirstLeafContent = this.path.PathByAppendingPath(this.internalPathToFirstLeafContent)), this._pathToFirstLeafContent;
    }
    get internalPathToFirstLeafContent() {
      let t5 = [], e2 = this;
      for (; e2 instanceof _k; ) e2.content.length > 0 && (t5.push(new p.Component(0)), e2 = e2.content[0]);
      return new p(t5);
    }
    AddContent(t5) {
      if (t5 instanceof Array) {
        let e2 = t5;
        for (let t6 of e2) this.AddContent(t6);
      } else {
        let e2 = t5;
        if (this._content.push(e2), e2.parent) throw new Error("content is already in " + e2.parent);
        e2.parent = this, this.TryAddNamedContent(e2);
      }
    }
    TryAddNamedContent(t5) {
      let e2 = a(t5);
      null != e2 && e2.hasValidName && this.AddToNamedContentOnly(e2);
    }
    AddToNamedContentOnly(t5) {
      if (m.AssertType(t5, S, "Can only add Runtime.Objects to a Runtime.Container"), s(t5, S).parent = this, null === t5.name) return v("namedContentObj.name");
      this.namedContent.set(t5.name, t5);
    }
    ContentAtPath(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : 0, n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : -1;
      -1 == n2 && (n2 = t5.length);
      let i2 = new R();
      i2.approximate = false;
      let s2 = this, a2 = this;
      for (let o2 = e2; o2 < n2; ++o2) {
        let e3 = t5.GetComponent(o2);
        if (null == s2) {
          i2.approximate = true;
          break;
        }
        let l2 = s2.ContentWithPathComponent(e3);
        if (null == l2) {
          i2.approximate = true;
          break;
        }
        const h2 = r(l2, _k);
        if (o2 < n2 - 1 && null == h2) {
          i2.approximate = true;
          break;
        }
        a2 = l2, s2 = h2;
      }
      return i2.obj = a2, i2;
    }
    InsertContent(t5, e2) {
      if (this.content.splice(e2, 0, t5), t5.parent) throw new Error("content is already in " + t5.parent);
      t5.parent = this, this.TryAddNamedContent(t5);
    }
    AddContentsOfContainer(t5) {
      this.content.push(...t5.content);
      for (let e2 of t5.content) e2.parent = this, this.TryAddNamedContent(e2);
    }
    ContentWithPathComponent(t5) {
      if (t5.isIndex) return t5.index >= 0 && t5.index < this.content.length ? this.content[t5.index] : null;
      if (t5.isParent) return this.parent;
      {
        if (null === t5.name) return v("component.name");
        let e2 = E(this.namedContent, t5.name, null);
        return e2.exists ? s(e2.result, S) : null;
      }
    }
    BuildStringOfHierarchy() {
      let t5;
      if (0 == arguments.length) return t5 = new y(), this.BuildStringOfHierarchy(t5, 0, null), t5.toString();
      t5 = arguments[0];
      let e2 = arguments[1], n2 = arguments[2];
      function i2() {
        for (let n3 = 0; n3 < 4 * e2; ++n3) t5.Append(" ");
      }
      i2(), t5.Append("["), this.hasValidName && t5.AppendFormat(" ({0})", this.name), this == n2 && t5.Append("  <---"), t5.AppendLine(), e2++;
      for (let r3 = 0; r3 < this.content.length; ++r3) {
        let s2 = this.content[r3];
        if (s2 instanceof _k) {
          s2.BuildStringOfHierarchy(t5, e2, n2);
        } else i2(), s2 instanceof O ? (t5.Append('"'), t5.Append(s2.toString().replace("\n", "\\n")), t5.Append('"')) : t5.Append(s2.toString());
        r3 != this.content.length - 1 && t5.Append(","), s2 instanceof _k || s2 != n2 || t5.Append("  <---"), t5.AppendLine();
      }
      let r2 = /* @__PURE__ */ new Map();
      for (let [t6, e3] of this.namedContent) this.content.indexOf(s(e3, S)) >= 0 || r2.set(t6, e3);
      if (r2.size > 0) {
        i2(), t5.AppendLine("-- named: --");
        for (let [, i3] of r2) {
          m.AssertType(i3, _k, "Can only print out named Containers"), i3.BuildStringOfHierarchy(t5, e2, n2), t5.AppendLine();
        }
      }
      e2--, i2(), t5.Append("]");
    }
  };
  !(function(t5) {
    var e2;
    (e2 = t5.CountFlags || (t5.CountFlags = {}))[e2.Start = 0] = "Start", e2[e2.Visits = 1] = "Visits", e2[e2.Turns = 2] = "Turns", e2[e2.CountStartOnly = 4] = "CountStartOnly";
  })(k || (k = {}));
  var D = class _D extends S {
    get commandType() {
      return this._commandType;
    }
    constructor() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : _D.CommandType.NotSet;
      super(), this._commandType = t5;
    }
    Copy() {
      return new _D(this.commandType);
    }
    static EvalStart() {
      return new _D(_D.CommandType.EvalStart);
    }
    static EvalOutput() {
      return new _D(_D.CommandType.EvalOutput);
    }
    static EvalEnd() {
      return new _D(_D.CommandType.EvalEnd);
    }
    static Duplicate() {
      return new _D(_D.CommandType.Duplicate);
    }
    static PopEvaluatedValue() {
      return new _D(_D.CommandType.PopEvaluatedValue);
    }
    static PopFunction() {
      return new _D(_D.CommandType.PopFunction);
    }
    static PopTunnel() {
      return new _D(_D.CommandType.PopTunnel);
    }
    static BeginString() {
      return new _D(_D.CommandType.BeginString);
    }
    static EndString() {
      return new _D(_D.CommandType.EndString);
    }
    static NoOp() {
      return new _D(_D.CommandType.NoOp);
    }
    static ChoiceCount() {
      return new _D(_D.CommandType.ChoiceCount);
    }
    static Turns() {
      return new _D(_D.CommandType.Turns);
    }
    static TurnsSince() {
      return new _D(_D.CommandType.TurnsSince);
    }
    static ReadCount() {
      return new _D(_D.CommandType.ReadCount);
    }
    static Random() {
      return new _D(_D.CommandType.Random);
    }
    static SeedRandom() {
      return new _D(_D.CommandType.SeedRandom);
    }
    static VisitIndex() {
      return new _D(_D.CommandType.VisitIndex);
    }
    static SequenceShuffleIndex() {
      return new _D(_D.CommandType.SequenceShuffleIndex);
    }
    static StartThread() {
      return new _D(_D.CommandType.StartThread);
    }
    static Done() {
      return new _D(_D.CommandType.Done);
    }
    static End() {
      return new _D(_D.CommandType.End);
    }
    static ListFromInt() {
      return new _D(_D.CommandType.ListFromInt);
    }
    static ListRange() {
      return new _D(_D.CommandType.ListRange);
    }
    static ListRandom() {
      return new _D(_D.CommandType.ListRandom);
    }
    static BeginTag() {
      return new _D(_D.CommandType.BeginTag);
    }
    static EndTag() {
      return new _D(_D.CommandType.EndTag);
    }
    toString() {
      return "ControlCommand " + this.commandType.toString();
    }
  };
  !(function(t5) {
    var e2;
    (e2 = t5.CommandType || (t5.CommandType = {}))[e2.NotSet = -1] = "NotSet", e2[e2.EvalStart = 0] = "EvalStart", e2[e2.EvalOutput = 1] = "EvalOutput", e2[e2.EvalEnd = 2] = "EvalEnd", e2[e2.Duplicate = 3] = "Duplicate", e2[e2.PopEvaluatedValue = 4] = "PopEvaluatedValue", e2[e2.PopFunction = 5] = "PopFunction", e2[e2.PopTunnel = 6] = "PopTunnel", e2[e2.BeginString = 7] = "BeginString", e2[e2.EndString = 8] = "EndString", e2[e2.NoOp = 9] = "NoOp", e2[e2.ChoiceCount = 10] = "ChoiceCount", e2[e2.Turns = 11] = "Turns", e2[e2.TurnsSince = 12] = "TurnsSince", e2[e2.ReadCount = 13] = "ReadCount", e2[e2.Random = 14] = "Random", e2[e2.SeedRandom = 15] = "SeedRandom", e2[e2.VisitIndex = 16] = "VisitIndex", e2[e2.SequenceShuffleIndex = 17] = "SequenceShuffleIndex", e2[e2.StartThread = 18] = "StartThread", e2[e2.Done = 19] = "Done", e2[e2.End = 20] = "End", e2[e2.ListFromInt = 21] = "ListFromInt", e2[e2.ListRange = 22] = "ListRange", e2[e2.ListRandom = 23] = "ListRandom", e2[e2.BeginTag = 24] = "BeginTag", e2[e2.EndTag = 25] = "EndTag", e2[e2.TOTAL_VALUES = 26] = "TOTAL_VALUES";
  })(D || (D = {}));
  var L = class extends c {
    constructor() {
      super(...arguments), this._prototypeRuntimeConstantExpression = null, this.outputWhenComplete = false, this.GenerateRuntimeObject = () => {
        const t5 = new k();
        return t5.AddContent(D.EvalStart()), this.GenerateIntoContainer(t5), this.outputWhenComplete && t5.AddContent(D.EvalOutput()), t5.AddContent(D.EvalEnd()), t5;
      }, this.GenerateConstantIntoContainer = (t5) => {
        null === this._prototypeRuntimeConstantExpression && (this._prototypeRuntimeConstantExpression = new k(), this.GenerateIntoContainer(this._prototypeRuntimeConstantExpression));
        for (const e2 of this._prototypeRuntimeConstantExpression.content) {
          const n2 = e2.Copy();
          n2 && t5.AddContent(n2);
        }
      }, this.toString = () => "No string value in JavaScript.";
    }
    get typeName() {
      return "Expression";
    }
    Equals(t5) {
      return false;
    }
  };
  var V = class extends S {
    toString() {
      return "Void";
    }
  };
  var j = class _j extends S {
    static CallWithName(t5) {
      return new _j(t5);
    }
    static CallExistsWithName(t5) {
      return this.GenerateNativeFunctionsIfNecessary(), this._nativeFunctions.get(t5);
    }
    get name() {
      return null === this._name ? v("NativeFunctionCall._name") : this._name;
    }
    set name(t5) {
      this._name = t5, this._isPrototype || (null === _j._nativeFunctions ? v("NativeFunctionCall._nativeFunctions") : this._prototype = _j._nativeFunctions.get(this._name) || null);
    }
    get numberOfParameters() {
      return this._prototype ? this._prototype.numberOfParameters : this._numberOfParameters;
    }
    set numberOfParameters(t5) {
      this._numberOfParameters = t5;
    }
    Call(t5) {
      if (this._prototype) return this._prototype.Call(t5);
      if (this.numberOfParameters != t5.length) throw new Error("Unexpected number of parameters");
      let e2 = false;
      for (let n3 of t5) {
        if (n3 instanceof V) throw new _("Attempting to perform " + this.name + ' on a void value. Did you forget to "return" a value from a function you called here?');
        n3 instanceof W && (e2 = true);
      }
      if (2 == t5.length && e2) return this.CallBinaryListOperation(t5);
      let n2 = this.CoerceValuesToSingleType(t5), i2 = n2[0].valueType;
      return i2 == f.Int || i2 == f.Float || i2 == f.String || i2 == f.DivertTarget || i2 == f.List ? this.CallType(n2) : null;
    }
    CallType(t5) {
      let e2 = s(t5[0], A), n2 = e2.valueType, i2 = e2, r2 = t5.length;
      if (2 == r2 || 1 == r2) {
        if (null === this._operationFuncs) return v("NativeFunctionCall._operationFuncs");
        let a2 = this._operationFuncs.get(n2);
        if (!a2) {
          const t6 = f[n2];
          throw new _("Cannot perform operation " + this.name + " on " + t6);
        }
        if (2 == r2) {
          let e3 = s(t5[1], A), n3 = a2;
          if (null === i2.value || null === e3.value) return v("NativeFunctionCall.Call BinaryOp values");
          let r3 = n3(i2.value, e3.value);
          return A.Create(r3);
        }
        {
          let t6 = a2;
          if (null === i2.value) return v("NativeFunctionCall.Call UnaryOp value");
          let n3 = t6(i2.value);
          return this.name === _j.Int ? A.Create(n3, f.Int) : this.name === _j.Float ? A.Create(n3, f.Float) : A.Create(n3, e2.valueType);
        }
      }
      throw new Error("Unexpected number of parameters to NativeFunctionCall: " + t5.length);
    }
    CallBinaryListOperation(t5) {
      if (("+" == this.name || "-" == this.name) && t5[0] instanceof W && t5[1] instanceof P) return this.CallListIncrementOperation(t5);
      let e2 = s(t5[0], A), n2 = s(t5[1], A);
      if (!("&&" != this.name && "||" != this.name || e2.valueType == f.List && n2.valueType == f.List)) {
        if (null === this._operationFuncs) return v("NativeFunctionCall._operationFuncs");
        let t6 = this._operationFuncs.get(f.Int);
        if (null === t6) return v("NativeFunctionCall.CallBinaryListOperation op");
        let i2 = (function(t7) {
          if ("boolean" == typeof t7) return t7;
          throw new Error(`${t7} is not a boolean`);
        })(t6(e2.isTruthy ? 1 : 0, n2.isTruthy ? 1 : 0));
        return new x(i2);
      }
      if (e2.valueType == f.List && n2.valueType == f.List) return this.CallType([e2, n2]);
      throw new _("Can not call use " + this.name + " operation on " + f[e2.valueType] + " and " + f[n2.valueType]);
    }
    CallListIncrementOperation(t5) {
      let e2 = s(t5[0], W), n2 = s(t5[1], P), i2 = new w();
      if (null === e2.value) return v("NativeFunctionCall.CallListIncrementOperation listVal.value");
      for (let [t6, r2] of e2.value) {
        let s2 = b.fromSerializedKey(t6);
        if (null === this._operationFuncs) return v("NativeFunctionCall._operationFuncs");
        let a2 = this._operationFuncs.get(f.Int);
        if (null === n2.value) return v("NativeFunctionCall.CallListIncrementOperation intVal.value");
        let o2 = a2(r2, n2.value), l2 = null;
        if (null === e2.value.origins) return v("NativeFunctionCall.CallListIncrementOperation listVal.value.origins");
        for (let t7 of e2.value.origins) if (t7.name == s2.originName) {
          l2 = t7;
          break;
        }
        if (null != l2) {
          let t7 = l2.TryGetItemWithValue(o2, b.Null);
          t7.exists && i2.Add(t7.result, o2);
        }
      }
      return new W(i2);
    }
    CoerceValuesToSingleType(t5) {
      let e2 = f.Int, n2 = null;
      for (let i3 of t5) {
        let t6 = s(i3, A);
        t6.valueType > e2 && (e2 = t6.valueType), t6.valueType == f.List && (n2 = r(t6, W));
      }
      let i2 = [];
      if (f[e2] == f[f.List]) for (let e3 of t5) {
        let t6 = s(e3, A);
        if (t6.valueType == f.List) i2.push(t6);
        else {
          if (t6.valueType != f.Int) {
            const e4 = f[t6.valueType];
            throw new _("Cannot mix Lists and " + e4 + " values in this operation");
          }
          {
            let e4 = parseInt(t6.valueObject);
            if (n2 = s(n2, W), null === n2.value) return v("NativeFunctionCall.CoerceValuesToSingleType specialCaseList.value");
            let r2 = n2.value.originOfMaxItem;
            if (null === r2) return v("NativeFunctionCall.CoerceValuesToSingleType list");
            let a2 = r2.TryGetItemWithValue(e4, b.Null);
            if (!a2.exists) throw new _("Could not find List item with the value " + e4 + " in " + r2.name);
            {
              let t7 = new W(a2.result, e4);
              i2.push(t7);
            }
          }
        }
      }
      else for (let n3 of t5) {
        let t6 = s(n3, A).Cast(e2);
        i2.push(t6);
      }
      return i2;
    }
    constructor() {
      if (super(), this._name = null, this._numberOfParameters = 0, this._prototype = null, this._isPrototype = false, this._operationFuncs = null, 0 === arguments.length) _j.GenerateNativeFunctionsIfNecessary();
      else if (1 === arguments.length) {
        let t5 = arguments[0];
        _j.GenerateNativeFunctionsIfNecessary(), this.name = t5;
      } else if (2 === arguments.length) {
        let t5 = arguments[0], e2 = arguments[1];
        this._isPrototype = true, this.name = t5, this.numberOfParameters = e2;
      }
    }
    static Identity(t5) {
      return t5;
    }
    static GenerateNativeFunctionsIfNecessary() {
      if (null == this._nativeFunctions) {
        this._nativeFunctions = /* @__PURE__ */ new Map(), this.AddIntBinaryOp(this.Add, ((t6, e3) => t6 + e3)), this.AddIntBinaryOp(this.Subtract, ((t6, e3) => t6 - e3)), this.AddIntBinaryOp(this.Multiply, ((t6, e3) => t6 * e3)), this.AddIntBinaryOp(this.Divide, ((t6, e3) => Math.floor(t6 / e3))), this.AddIntBinaryOp(this.Mod, ((t6, e3) => t6 % e3)), this.AddIntUnaryOp(this.Negate, ((t6) => -t6)), this.AddIntBinaryOp(this.Equal, ((t6, e3) => t6 == e3)), this.AddIntBinaryOp(this.Greater, ((t6, e3) => t6 > e3)), this.AddIntBinaryOp(this.Less, ((t6, e3) => t6 < e3)), this.AddIntBinaryOp(this.GreaterThanOrEquals, ((t6, e3) => t6 >= e3)), this.AddIntBinaryOp(this.LessThanOrEquals, ((t6, e3) => t6 <= e3)), this.AddIntBinaryOp(this.NotEquals, ((t6, e3) => t6 != e3)), this.AddIntUnaryOp(this.Not, ((t6) => 0 == t6)), this.AddIntBinaryOp(this.And, ((t6, e3) => 0 != t6 && 0 != e3)), this.AddIntBinaryOp(this.Or, ((t6, e3) => 0 != t6 || 0 != e3)), this.AddIntBinaryOp(this.Max, ((t6, e3) => Math.max(t6, e3))), this.AddIntBinaryOp(this.Min, ((t6, e3) => Math.min(t6, e3))), this.AddIntBinaryOp(this.Pow, ((t6, e3) => Math.pow(t6, e3))), this.AddIntUnaryOp(this.Floor, _j.Identity), this.AddIntUnaryOp(this.Ceiling, _j.Identity), this.AddIntUnaryOp(this.Int, _j.Identity), this.AddIntUnaryOp(this.Float, ((t6) => t6)), this.AddFloatBinaryOp(this.Add, ((t6, e3) => t6 + e3)), this.AddFloatBinaryOp(this.Subtract, ((t6, e3) => t6 - e3)), this.AddFloatBinaryOp(this.Multiply, ((t6, e3) => t6 * e3)), this.AddFloatBinaryOp(this.Divide, ((t6, e3) => t6 / e3)), this.AddFloatBinaryOp(this.Mod, ((t6, e3) => t6 % e3)), this.AddFloatUnaryOp(this.Negate, ((t6) => -t6)), this.AddFloatBinaryOp(this.Equal, ((t6, e3) => t6 == e3)), this.AddFloatBinaryOp(this.Greater, ((t6, e3) => t6 > e3)), this.AddFloatBinaryOp(this.Less, ((t6, e3) => t6 < e3)), this.AddFloatBinaryOp(this.GreaterThanOrEquals, ((t6, e3) => t6 >= e3)), this.AddFloatBinaryOp(this.LessThanOrEquals, ((t6, e3) => t6 <= e3)), this.AddFloatBinaryOp(this.NotEquals, ((t6, e3) => t6 != e3)), this.AddFloatUnaryOp(this.Not, ((t6) => 0 == t6)), this.AddFloatBinaryOp(this.And, ((t6, e3) => 0 != t6 && 0 != e3)), this.AddFloatBinaryOp(this.Or, ((t6, e3) => 0 != t6 || 0 != e3)), this.AddFloatBinaryOp(this.Max, ((t6, e3) => Math.max(t6, e3))), this.AddFloatBinaryOp(this.Min, ((t6, e3) => Math.min(t6, e3))), this.AddFloatBinaryOp(this.Pow, ((t6, e3) => Math.pow(t6, e3))), this.AddFloatUnaryOp(this.Floor, ((t6) => Math.floor(t6))), this.AddFloatUnaryOp(this.Ceiling, ((t6) => Math.ceil(t6))), this.AddFloatUnaryOp(this.Int, ((t6) => Math.floor(t6))), this.AddFloatUnaryOp(this.Float, _j.Identity), this.AddStringBinaryOp(this.Add, ((t6, e3) => t6 + e3)), this.AddStringBinaryOp(this.Equal, ((t6, e3) => t6 === e3)), this.AddStringBinaryOp(this.NotEquals, ((t6, e3) => !(t6 === e3))), this.AddStringBinaryOp(this.Has, ((t6, e3) => t6.includes(e3))), this.AddStringBinaryOp(this.Hasnt, ((t6, e3) => !t6.includes(e3))), this.AddListBinaryOp(this.Add, ((t6, e3) => t6.Union(e3))), this.AddListBinaryOp(this.Subtract, ((t6, e3) => t6.Without(e3))), this.AddListBinaryOp(this.Has, ((t6, e3) => t6.Contains(e3))), this.AddListBinaryOp(this.Hasnt, ((t6, e3) => !t6.Contains(e3))), this.AddListBinaryOp(this.Intersect, ((t6, e3) => t6.Intersect(e3))), this.AddListBinaryOp(this.Equal, ((t6, e3) => t6.Equals(e3))), this.AddListBinaryOp(this.Greater, ((t6, e3) => t6.GreaterThan(e3))), this.AddListBinaryOp(this.Less, ((t6, e3) => t6.LessThan(e3))), this.AddListBinaryOp(this.GreaterThanOrEquals, ((t6, e3) => t6.GreaterThanOrEquals(e3))), this.AddListBinaryOp(this.LessThanOrEquals, ((t6, e3) => t6.LessThanOrEquals(e3))), this.AddListBinaryOp(this.NotEquals, ((t6, e3) => !t6.Equals(e3))), this.AddListBinaryOp(this.And, ((t6, e3) => t6.Count > 0 && e3.Count > 0)), this.AddListBinaryOp(this.Or, ((t6, e3) => t6.Count > 0 || e3.Count > 0)), this.AddListUnaryOp(this.Not, ((t6) => 0 == t6.Count ? 1 : 0)), this.AddListUnaryOp(this.Invert, ((t6) => t6.inverse)), this.AddListUnaryOp(this.All, ((t6) => t6.all)), this.AddListUnaryOp(this.ListMin, ((t6) => t6.MinAsList())), this.AddListUnaryOp(this.ListMax, ((t6) => t6.MaxAsList())), this.AddListUnaryOp(this.Count, ((t6) => t6.Count)), this.AddListUnaryOp(this.ValueOfList, ((t6) => t6.maxItem.Value));
        let t5 = (t6, e3) => t6.Equals(e3), e2 = (t6, e3) => !t6.Equals(e3);
        this.AddOpToNativeFunc(this.Equal, 2, f.DivertTarget, t5), this.AddOpToNativeFunc(this.NotEquals, 2, f.DivertTarget, e2);
      }
    }
    AddOpFuncForType(t5, e2) {
      null == this._operationFuncs && (this._operationFuncs = /* @__PURE__ */ new Map()), this._operationFuncs.set(t5, e2);
    }
    static AddOpToNativeFunc(t5, e2, n2, i2) {
      if (null === this._nativeFunctions) return v("NativeFunctionCall._nativeFunctions");
      let r2 = this._nativeFunctions.get(t5);
      r2 || (r2 = new _j(t5, e2), this._nativeFunctions.set(t5, r2)), r2.AddOpFuncForType(n2, i2);
    }
    static AddIntBinaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 2, f.Int, e2);
    }
    static AddIntUnaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 1, f.Int, e2);
    }
    static AddFloatBinaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 2, f.Float, e2);
    }
    static AddFloatUnaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 1, f.Float, e2);
    }
    static AddStringBinaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 2, f.String, e2);
    }
    static AddListBinaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 2, f.List, e2);
    }
    static AddListUnaryOp(t5, e2) {
      this.AddOpToNativeFunc(t5, 1, f.List, e2);
    }
    toString() {
      return 'Native "' + this.name + '"';
    }
  };
  j.Add = "+", j.Subtract = "-", j.Divide = "/", j.Multiply = "*", j.Mod = "%", j.Negate = "_", j.Equal = "==", j.Greater = ">", j.Less = "<", j.GreaterThanOrEquals = ">=", j.LessThanOrEquals = "<=", j.NotEquals = "!=", j.Not = "!", j.And = "&&", j.Or = "||", j.Min = "MIN", j.Max = "MAX", j.Pow = "POW", j.Floor = "FLOOR", j.Ceiling = "CEILING", j.Int = "INT", j.Float = "FLOAT", j.Has = "?", j.Hasnt = "!?", j.Intersect = "^", j.ListMin = "LIST_MIN", j.ListMax = "LIST_MAX", j.All = "LIST_ALL", j.Count = "LIST_COUNT", j.ValueOfList = "LIST_VALUE", j.Invert = "LIST_INVERT", j._nativeFunctions = null;
  var B = class _B extends L {
    constructor(t5, e2) {
      if (super(), this.isInt = () => "int" == this.subtype, this.isFloat = () => "float" == this.subtype, this.isBool = () => "bool" == this.subtype, this.GenerateIntoContainer = (t6) => {
        this.isInt() ? t6.AddContent(new P(this.value)) : this.isFloat() ? t6.AddContent(new N(this.value)) : this.isBool() && t6.AddContent(new x(this.value));
      }, this.toString = () => String(this.value), ("number" != typeof t5 || Number.isNaN(t5)) && "boolean" != typeof t5) throw new Error("Unexpected object type in NumberExpression.");
      this.value = t5, this.subtype = e2;
    }
    get typeName() {
      return "Number";
    }
    Equals(t5) {
      const e2 = r(t5, _B);
      return !!e2 && (e2.subtype == this.subtype && e2.value == this.value);
    }
  };
  var M = class extends L {
    get nativeNameForOp() {
      return "-" === this.op ? "_" : "not" === this.op ? "!" : this.op;
    }
    constructor(t5, e2) {
      super(), this.op = e2, this.GenerateIntoContainer = (t6) => {
        this.innerExpression.GenerateIntoContainer(t6), t6.AddContent(j.CallWithName(this.nativeNameForOp));
      }, this.toString = () => this.nativeNameForOp + this.innerExpression, this.innerExpression = this.AddContent(t5);
    }
    get typeName() {
      return "UnaryExpression";
    }
  };
  M.WithInner = (t5, e2) => {
    const n2 = r(t5, B);
    if (n2) {
      if ("-" === e2) {
        if (n2.isInt()) return new B(-n2.value, "int");
        if (n2.isFloat()) return new B(-n2.value, "float");
      } else if ("!" == e2 || "not" == e2) {
        if (n2.isInt()) return new B(0 == n2.value, "bool");
        if (n2.isFloat()) return new B(0 == n2.value, "bool");
        if (n2.isBool()) return new B(!n2.value, "bool");
      }
      throw new Error("Unexpected operation or number type");
    }
    return new M(t5, e2);
  };
  var G = class extends L {
    constructor(t5, e2, n2) {
      super(), this.opName = n2, this.GenerateIntoContainer = (t6) => {
        this.leftExpression.GenerateIntoContainer(t6), this.rightExpression.GenerateIntoContainer(t6), this.opName = this.NativeNameForOp(this.opName), t6.AddContent(j.CallWithName(this.opName));
      }, this.NativeNameForOp = (t6) => "and" === t6 ? "&&" : "or" === t6 ? "||" : "mod" === t6 ? "%" : "has" === t6 ? "?" : "hasnt" === t6 ? "!?" : t6, this.toString = () => `(${this.leftExpression} ${this.opName} ${this.rightExpression})`, this.leftExpression = this.AddContent(t5), this.rightExpression = this.AddContent(e2), this.opName = n2;
    }
    get typeName() {
      return "BinaryExpression";
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), "?" === this.NativeNameForOp(this.opName)) {
        const t6 = r(this.leftExpression, M);
        null === t6 || "not" !== t6.op && "!" !== t6.op || this.Error(`Using 'not' or '!' here negates '${t6.innerExpression}' rather than the result of the '?' or 'has' operator. You need to add parentheses around the (A ? B) expression.`);
      }
    }
  };
  var $ = class {
    constructor(t5) {
      this.set = /* @__PURE__ */ new Set(), this.Add = (t6) => this.set.add(t6), this.AddRange = (t6, e2) => {
        for (let n2 = t6.charCodeAt(0); n2 <= e2.charCodeAt(0); ++n2) this.Add(String.fromCharCode(n2));
        return this;
      }, this.AddCharacters = (t6) => {
        if ("string" == typeof t6 || Array.isArray(t6)) for (const e2 of t6) this.Add(e2);
        else for (const e2 of t6.set) this.Add(e2);
        return this;
      }, t5 && this.AddCharacters(t5);
    }
  };
  $.FromRange = (t5, e2) => new $().AddRange(t5, e2);
  var q = class {
    constructor(t5, e2) {
      let n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : [];
      if (this._start = t5, this._end = e2, this._correspondingCharSet = new $(), this._excludes = /* @__PURE__ */ new Set(), this.ToCharacterSet = () => {
        if (0 === this._correspondingCharSet.set.size) for (let t6, e3 = this.start.charCodeAt(0); e3 <= this.end.charCodeAt(0); e3 += 1) t6 = String.fromCharCode(e3), this._excludes.has(t6) || this._correspondingCharSet.AddCharacters(t6);
        return this._correspondingCharSet;
      }, n2 instanceof $) this._excludes = n2.set;
      else for (const t6 of n2) this._excludes.add(t6);
    }
    get start() {
      return this._start;
    }
    get end() {
      return this._end;
    }
  };
  q.Define = function(t5, e2) {
    return new q(t5, e2, arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : []);
  };
  var U = class extends S {
    constructor() {
      let t5 = !(arguments.length > 0 && void 0 !== arguments[0]) || arguments[0];
      super(), this._pathOnChoice = null, this.hasCondition = false, this.hasStartContent = false, this.hasChoiceOnlyContent = false, this.isInvisibleDefault = false, this.onceOnly = true, this.onceOnly = t5;
    }
    get pathOnChoice() {
      if (null != this._pathOnChoice && this._pathOnChoice.isRelative) {
        let t5 = this.choiceTarget;
        t5 && (this._pathOnChoice = t5.path);
      }
      return this._pathOnChoice;
    }
    set pathOnChoice(t5) {
      this._pathOnChoice = t5;
    }
    get choiceTarget() {
      return null === this._pathOnChoice ? v("ChoicePoint._pathOnChoice") : this.ResolvePath(this._pathOnChoice).container;
    }
    get pathStringOnChoice() {
      return null === this.pathOnChoice ? v("ChoicePoint.pathOnChoice") : this.CompactPathString(this.pathOnChoice);
    }
    set pathStringOnChoice(t5) {
      this.pathOnChoice = new p(t5);
    }
    get flags() {
      let t5 = 0;
      return this.hasCondition && (t5 |= 1), this.hasStartContent && (t5 |= 2), this.hasChoiceOnlyContent && (t5 |= 4), this.isInvisibleDefault && (t5 |= 8), this.onceOnly && (t5 |= 16), t5;
    }
    set flags(t5) {
      this.hasCondition = (1 & t5) > 0, this.hasStartContent = (2 & t5) > 0, this.hasChoiceOnlyContent = (4 & t5) > 0, this.isInvisibleDefault = (8 & t5) > 0, this.onceOnly = (16 & t5) > 0;
    }
    toString() {
      if (null === this.pathOnChoice) return v("ChoicePoint.pathOnChoice");
      return "Choice: -> " + this.pathOnChoice.toString();
    }
  };
  !(function(t5) {
    t5[t5.Tunnel = 0] = "Tunnel", t5[t5.Function = 1] = "Function", t5[t5.FunctionEvaluationFromGame = 2] = "FunctionEvaluationFromGame";
  })(g || (g = {}));
  var K = class _K {
    constructor() {
      this.container = null, this.index = -1, 2 === arguments.length && (this.container = arguments[0], this.index = arguments[1]);
    }
    Resolve() {
      return this.index < 0 ? this.container : null == this.container ? null : 0 == this.container.content.length ? this.container : this.index >= this.container.content.length ? null : this.container.content[this.index];
    }
    get isNull() {
      return null == this.container;
    }
    get path() {
      return this.isNull ? null : this.index >= 0 ? this.container.path.PathByAppendingComponent(new p.Component(this.index)) : this.container.path;
    }
    toString() {
      return this.container ? "Ink Pointer -> " + this.container.path.toString() + " -- index " + this.index : "Ink Pointer (null)";
    }
    copy() {
      return new _K(this.container, this.index);
    }
    static StartOf(t5) {
      return new _K(t5, 0);
    }
    static get Null() {
      return new _K(null, -1);
    }
  };
  var H = class t3 extends S {
    get targetPath() {
      if (null != this._targetPath && this._targetPath.isRelative) {
        let t5 = this.targetPointer.Resolve();
        t5 && (this._targetPath = t5.path);
      }
      return this._targetPath;
    }
    set targetPath(t5) {
      this._targetPath = t5, this._targetPointer = K.Null;
    }
    get targetPointer() {
      if (this._targetPointer.isNull) {
        let t5 = this.ResolvePath(this._targetPath).obj;
        if (null === this._targetPath) return v("this._targetPath");
        if (null === this._targetPath.lastComponent) return v("this._targetPath.lastComponent");
        if (this._targetPath.lastComponent.isIndex) {
          if (null === t5) return v("targetObj");
          this._targetPointer.container = t5.parent instanceof k ? t5.parent : null, this._targetPointer.index = this._targetPath.lastComponent.index;
        } else this._targetPointer = K.StartOf(t5 instanceof k ? t5 : null);
      }
      return this._targetPointer.copy();
    }
    get targetPathString() {
      return null == this.targetPath ? null : this.CompactPathString(this.targetPath);
    }
    set targetPathString(t5) {
      this.targetPath = null == t5 ? null : new p(t5);
    }
    get hasVariableTarget() {
      return null != this.variableDivertName;
    }
    constructor(t5) {
      super(), this._targetPath = null, this._targetPointer = K.Null, this.variableDivertName = null, this.pushesToStack = false, this.stackPushType = 0, this.isExternal = false, this.externalArgs = 0, this.isConditional = false, this.pushesToStack = false, void 0 !== t5 && (this.pushesToStack = true, this.stackPushType = t5);
    }
    Equals(e2) {
      let n2 = e2;
      return n2 instanceof t3 && this.hasVariableTarget == n2.hasVariableTarget && (this.hasVariableTarget ? this.variableDivertName == n2.variableDivertName : null === this.targetPath ? v("this.targetPath") : this.targetPath.Equals(n2.targetPath));
    }
    toString() {
      if (this.hasVariableTarget) return "Divert(variable: " + this.variableDivertName + ")";
      if (null == this.targetPath) return "Divert(null)";
      {
        let t5 = new y(), e2 = this.targetPath.toString();
        return t5.Append("Divert"), this.isConditional && t5.Append("?"), this.pushesToStack && (this.stackPushType == g.Function ? t5.Append(" function") : t5.Append(" tunnel")), t5.Append(" -> "), t5.Append(this.targetPathString), t5.Append(" ("), t5.Append(e2), t5.Append(")"), t5.toString();
      }
    }
  };
  var J;
  !(function(t5) {
    t5[t5.Knot = 0] = "Knot", t5[t5.List = 1] = "List", t5[t5.ListItem = 2] = "ListItem", t5[t5.Var = 3] = "Var", t5[t5.SubFlowAndWeave = 4] = "SubFlowAndWeave", t5[t5.Arg = 5] = "Arg", t5[t5.Temp = 6] = "Temp";
  })(J || (J = {}));
  var z = class extends S {
    constructor(t5, e2) {
      super(), this.variableName = t5 || null, this.isNewDeclaration = !!e2, this.isGlobal = false;
    }
    toString() {
      return "VarAssign to " + this.variableName;
    }
  };
  var X = class extends c {
    get runtimeChoice() {
      if (!this._runtimeChoice) throw new Error();
      return this._runtimeChoice;
    }
    get name() {
      var t5;
      return (null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name) || null;
    }
    get condition() {
      return this._condition;
    }
    set condition(t5) {
      this._condition = t5, t5 && this.AddContent(t5);
    }
    get runtimeContainer() {
      return this._innerContentContainer;
    }
    get innerContentContainer() {
      return this._innerContentContainer;
    }
    get containerForCounting() {
      return this._innerContentContainer;
    }
    get runtimePath() {
      if (!this.innerContentContainer || !this.innerContentContainer.path) throw new Error();
      return this.innerContentContainer.path;
    }
    constructor(t5, e2, n2) {
      super(), this._condition = null, this._innerContentContainer = null, this._outerContainer = null, this._runtimeChoice = null, this._returnToR1 = null, this._returnToR2 = null, this._r1Label = null, this._r2Label = null, this._divertToStartContentOuter = null, this._divertToStartContentInner = null, this._startContentRuntimeContainer = null, this.isInvisibleDefault = false, this.hasWeaveStyleInlineBrackets = false, this.GenerateRuntimeObject = () => {
        if (this._outerContainer = new k(), this._runtimeChoice = new U(this.onceOnly), this._runtimeChoice.isInvisibleDefault = this.isInvisibleDefault, (this.startContent || this.choiceOnlyContent || this.condition) && this._outerContainer.AddContent(D.EvalStart()), this.startContent) {
          this._returnToR1 = new I(), this._outerContainer.AddContent(this._returnToR1);
          const t6 = new z("$r", true);
          this._outerContainer.AddContent(t6), this._outerContainer.AddContent(D.BeginString()), this._divertToStartContentOuter = new H(), this._outerContainer.AddContent(this._divertToStartContentOuter), this._startContentRuntimeContainer = this.startContent.GenerateRuntimeObject(), this._startContentRuntimeContainer.name = "s";
          const e3 = new H();
          e3.variableDivertName = "$r", this._startContentRuntimeContainer.AddContent(e3), this._outerContainer.AddToNamedContentOnly(this._startContentRuntimeContainer), this._r1Label = new k(), this._r1Label.name = "$r1", this._outerContainer.AddContent(this._r1Label), this._outerContainer.AddContent(D.EndString()), this._runtimeChoice.hasStartContent = true;
        }
        if (this.choiceOnlyContent) {
          this._outerContainer.AddContent(D.BeginString());
          const t6 = this.choiceOnlyContent.GenerateRuntimeObject();
          this._outerContainer.AddContentsOfContainer(t6), this._outerContainer.AddContent(D.EndString()), this._runtimeChoice.hasChoiceOnlyContent = true;
        }
        if (this.condition && (this.condition.GenerateIntoContainer(this._outerContainer), this._runtimeChoice.hasCondition = true), (this.startContent || this.choiceOnlyContent || this.condition) && this._outerContainer.AddContent(D.EvalEnd()), this._outerContainer.AddContent(this._runtimeChoice), this._innerContentContainer = new k(), this.startContent) {
          this._returnToR2 = new I(), this._innerContentContainer.AddContent(D.EvalStart()), this._innerContentContainer.AddContent(this._returnToR2), this._innerContentContainer.AddContent(D.EvalEnd());
          const t6 = new z("$r", true);
          this._innerContentContainer.AddContent(t6), this._divertToStartContentInner = new H(), this._innerContentContainer.AddContent(this._divertToStartContentInner), this._r2Label = new k(), this._r2Label.name = "$r2", this._innerContentContainer.AddContent(this._r2Label);
        }
        if (this.innerContent) {
          const t6 = this.innerContent.GenerateRuntimeObject();
          this._innerContentContainer.AddContentsOfContainer(t6);
        }
        return this.story.countAllVisits && (this._innerContentContainer.visitsShouldBeCounted = true), this._innerContentContainer.countingAtStartOnly = true, this._outerContainer;
      }, this.toString = () => null !== this.choiceOnlyContent ? `* ${this.startContent}[${this.choiceOnlyContent}]...` : `* ${this.startContent}...`, this.startContent = t5, this.choiceOnlyContent = e2, this.innerContent = n2, this.indentationDepth = 1, t5 && this.AddContent(this.startContent), e2 && this.AddContent(this.choiceOnlyContent), n2 && this.AddContent(this.innerContent), this.onceOnly = true;
    }
    get typeName() {
      return "Choice";
    }
    ResolveReferences(t5) {
      var e2;
      if (this._innerContentContainer && (this.runtimeChoice.pathOnChoice = this._innerContentContainer.path, this.onceOnly && (this._innerContentContainer.visitsShouldBeCounted = true)), this._returnToR1) {
        if (!this._r1Label) throw new Error();
        this._returnToR1.targetPath = this._r1Label.path;
      }
      if (this._returnToR2) {
        if (!this._r2Label) throw new Error();
        this._returnToR2.targetPath = this._r2Label.path;
      }
      if (this._divertToStartContentOuter) {
        if (!this._startContentRuntimeContainer) throw new Error();
        this._divertToStartContentOuter.targetPath = this._startContentRuntimeContainer.path;
      }
      if (this._divertToStartContentInner) {
        if (!this._startContentRuntimeContainer) throw new Error();
        this._divertToStartContentInner.targetPath = this._startContentRuntimeContainer.path;
      }
      super.ResolveReferences(t5), this.identifier && ((null === (e2 = this.identifier) || void 0 === e2 ? void 0 : e2.name) || "").length > 0 && t5.CheckForNamingCollisions(this, this.identifier, J.SubFlowAndWeave);
    }
  };
  var Y = class _Y {
    constructor() {
      this.characterIndex = 0, this.characterInLineIndex = 0, this.lineIndex = 0, this.reportedErrorInScope = false, this.uniqueId = 0, this.customFlags = 0, this.CopyFrom = (t5) => {
        _Y._uniqueIdCounter++, this.uniqueId = _Y._uniqueIdCounter, this.characterIndex = t5.characterIndex, this.characterInLineIndex = t5.characterInLineIndex, this.lineIndex = t5.lineIndex, this.customFlags = t5.customFlags, this.reportedErrorInScope = false;
      }, this.SquashFrom = (t5) => {
        this.characterIndex = t5.characterIndex, this.characterInLineIndex = t5.characterInLineIndex, this.lineIndex = t5.lineIndex, this.reportedErrorInScope = t5.reportedErrorInScope, this.customFlags = t5.customFlags;
      };
    }
  };
  Y._uniqueIdCounter = 1e3;
  var Z = class {
    get currentElement() {
      return this._stack[this._numElements - 1];
    }
    get lineIndex() {
      return this.currentElement.lineIndex;
    }
    set lineIndex(t5) {
      this.currentElement.lineIndex = t5;
    }
    get characterIndex() {
      return this.currentElement.characterIndex;
    }
    set characterIndex(t5) {
      this.currentElement.characterIndex = t5;
    }
    get characterInLineIndex() {
      return this.currentElement.characterInLineIndex;
    }
    set characterInLineIndex(t5) {
      this.currentElement.characterInLineIndex = t5;
    }
    get customFlags() {
      return this.currentElement.customFlags;
    }
    set customFlags(t5) {
      this.currentElement.customFlags = t5;
    }
    get errorReportedAlreadyInScope() {
      return this.currentElement.reportedErrorInScope;
    }
    get stackHeight() {
      return this._numElements;
    }
    constructor() {
      this._stack = [], this._numElements = 0, this.StringParserState = () => {
        this._stack = new Array(200);
        for (let t5 = 0; t5 < 200; ++t5) this._stack[t5] = new Y();
        this._numElements = 1;
      }, this.Push = () => {
        if (this._numElements >= this._stack.length && this._numElements > 0) throw new Error("Stack overflow in parser state.");
        const t5 = this._stack[this._numElements - 1], e2 = this._stack[this._numElements];
        return this._numElements++, e2.CopyFrom(t5), e2.uniqueId;
      }, this.Pop = (t5) => {
        if (1 == this._numElements) throw new Error("Attempting to remove final stack element is illegal! Mismatched Begin/Succceed/Fail?");
        if (this.currentElement.uniqueId != t5) throw new Error("Mismatched rule IDs while Poping - do you have mismatched Begin/Succeed/Fail?");
        this._numElements -= 1;
      }, this.Peek = (t5) => {
        if (this.currentElement.uniqueId != t5) throw new Error("Mismatched rule IDs while Peeking - do you have mismatched Begin/Succeed/Fail?");
        return this._stack[this._numElements - 1];
      }, this.PeekPenultimate = () => this._numElements >= 2 ? this._stack[this._numElements - 2] : null, this.Squash = () => {
        if (this._numElements < 2) throw new Error("Attempting to remove final stack element is illegal! Mismatched Begin/Succceed/Fail?");
        const t5 = this._stack[this._numElements - 2], e2 = this._stack[this._numElements - 1];
        t5.SquashFrom(e2), this._numElements -= 1;
      }, this.NoteErrorReported = () => {
        for (const t5 of this._stack) t5.reportedErrorInScope = true;
      };
      for (let t5 = 0; t5 < 200; t5++) this._stack[t5] = new Y();
      this._numElements = 1;
    }
  };
  var Q = /* @__PURE__ */ Symbol("ParseSuccessStruct");
  var tt = class _tt {
    constructor(t5) {
      var e2 = this;
      this.ParseRule = null, this.errorHandler = null, this.hadError = false, this.BeginRule = () => this.state.Push(), this.FailRule = (t6) => (this.state.Pop(t6), null), this.CancelRule = (t6) => {
        this.state.Pop(t6);
      }, this.SucceedRule = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null;
        const i2 = e2.state.Peek(t6), r2 = e2.state.PeekPenultimate();
        e2.RuleDidSucceed && e2.RuleDidSucceed(n3, r2, i2), e2.state.Squash();
        let s2 = n3;
        return null === s2 && (s2 = _tt.ParseSuccess), s2;
      }, this.Expect = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null, r2 = e2.ParseObject(t6);
        if (null === r2) {
          let s2;
          null === n3 && (n3 = t6.name);
          const a2 = e2.LineRemainder();
          s2 = null === a2 || 0 === a2.length ? "end of line" : `'${a2}'`, e2.Error(`Expected ${n3} but saw ${s2}`), null !== i2 && (r2 = i2());
        }
        return r2;
      }, this.Error = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] && arguments[1];
        e2.ErrorOnLine(t6, e2.lineIndex + 1, n3);
      }, this.ErrorWithParsedObject = function(t6, n3) {
        let i2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
        e2.ErrorOnLine(t6, n3.debugMetadata ? n3.debugMetadata.startLineNumber : -1, i2);
      }, this.ErrorOnLine = (t6, e3, n3) => {
        if (!this.state.errorReportedAlreadyInScope) {
          const i2 = n3 ? "Warning" : "Error";
          if (!this.errorHandler) throw new Error(`${i2} on line ${e3}: ${t6}`);
          this.errorHandler(t6, this.index, e3 - 1, n3), this.state.NoteErrorReported();
        }
        n3 || (this.hadError = true);
      }, this.Warning = (t6) => this.Error(t6, true), this.LineRemainder = () => this.Peek((() => this.ParseUntilCharactersFromString("\n\r"))), this.SetFlag = (t6, e3) => {
        e3 ? this.state.customFlags |= t6 : this.state.customFlags &= ~t6;
      }, this.GetFlag = (t6) => Boolean(this.state.customFlags & t6), this.ParseObject = (t6) => {
        const e3 = this.BeginRule(), n3 = this.state.stackHeight, i2 = t6();
        if (n3 !== this.state.stackHeight) throw new Error("Mismatched Begin/Fail/Succeed rules");
        return null === i2 ? this.FailRule(e3) : (this.SucceedRule(e3, i2), i2);
      }, this.Parse = (t6) => {
        const e3 = this.BeginRule(), n3 = t6();
        return null === n3 ? (this.FailRule(e3), null) : (this.SucceedRule(e3, n3), n3);
      }, this.OneOf = (t6) => {
        for (const e3 of t6) {
          const t7 = this.ParseObject(e3);
          if (null !== t7) return t7;
        }
        return null;
      }, this.OneOrMore = (t6) => {
        const e3 = [];
        let n3 = null;
        do {
          n3 = this.ParseObject(t6), null !== n3 && e3.push(n3);
        } while (null !== n3);
        return e3.length > 0 ? e3 : null;
      }, this.Optional = (t6) => () => {
        const e3 = this.ParseObject(t6);
        return null === e3 ? _tt.ParseSuccess : e3;
      }, this.Exclude = (t6) => () => this.ParseObject(t6) && _tt.ParseSuccess, this.OptionalExclude = (t6) => () => (this.ParseObject(t6), _tt.ParseSuccess), this.String = (t6) => () => this.ParseString(t6), this.TryAddResultToList = function(t6, e3) {
        let n3 = !(arguments.length > 2 && void 0 !== arguments[2]) || arguments[2];
        if (t6 !== _tt.ParseSuccess) {
          if (n3 && Array.isArray(t6)) {
            const n4 = t6;
            if (null !== n4) {
              for (const t7 of n4) e3.push(t7);
              return;
            }
          }
          e3.push(t6);
        }
      }, this.Interleave = function(t6, n3) {
        let i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null, r2 = !(arguments.length > 3 && void 0 !== arguments[3]) || arguments[3];
        const s2 = e2.BeginRule(), a2 = [], o2 = e2.ParseObject(t6);
        if (null === o2) return e2.FailRule(s2);
        e2.TryAddResultToList(o2, a2, r2);
        let l2 = null, h2 = null;
        do {
          if (null !== i2 && null !== e2.Peek(i2)) break;
          if (l2 = e2.ParseObject(n3), null === l2) break;
          if (e2.TryAddResultToList(l2, a2, r2), h2 = null, null !== l2) {
            if (h2 = e2.ParseObject(t6), null === h2) break;
            e2.TryAddResultToList(h2, a2, r2);
          }
        } while ((null !== l2 || null !== h2) && (l2 !== _tt.ParseSuccess || h2 != _tt.ParseSuccess) && e2.remainingLength > 0);
        return 0 === a2.length ? e2.FailRule(s2) : e2.SucceedRule(s2, a2);
      }, this.ParseString = (t6) => {
        if (t6.length > this.remainingLength) return null;
        const e3 = this.BeginRule();
        let n3 = this.index, i2 = this.characterInLineIndex, r2 = this.lineIndex, s2 = true;
        for (let e4 = 0; e4 < t6.length; e4 += 1) {
          const a2 = t6[e4];
          if (this._chars[n3] !== a2) {
            s2 = false;
            break;
          }
          "\n" === a2 && (r2++, i2 = -1), n3++, i2++;
        }
        return this.index = n3, this.characterInLineIndex = i2, this.lineIndex = r2, s2 ? this.SucceedRule(e3, t6) : this.FailRule(e3);
      }, this.ParseSingleCharacter = () => {
        if (this.remainingLength > 0) {
          const t6 = this._chars[this.index];
          return "\n" === t6 && (this.lineIndex += 1, this.characterInLineIndex = -1), this.index += 1, this.characterInLineIndex += 1, t6;
        }
        return "0";
      }, this.ParseUntilCharactersFromString = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1;
        return e2.ParseCharactersFromString(t6, false, n3);
      }, this.ParseUntilCharactersFromCharSet = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1;
        return e2.ParseCharactersFromCharSet(t6, false, n3);
      }, this.ParseCharactersFromString = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1, i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : -1;
        const r2 = new $(t6);
        return "number" == typeof n3 ? e2.ParseCharactersFromCharSet(r2, true, n3) : e2.ParseCharactersFromCharSet(r2, n3, i2);
      }, this.ParseCharactersFromCharSet = function(t6) {
        let n3 = !(arguments.length > 1 && void 0 !== arguments[1]) || arguments[1], i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : -1;
        -1 === i2 && (i2 = Number.MAX_SAFE_INTEGER);
        const r2 = e2.index;
        let s2 = e2.index, a2 = e2.characterInLineIndex, o2 = e2.lineIndex, l2 = 0;
        for (; s2 < e2._chars.length && t6.set.has(e2._chars[s2]) === n3 && l2 < i2; ) "\n" === e2._chars[s2] && (o2 += 1, a2 = -1), s2 += 1, a2 += 1, l2 += 1;
        e2.index = s2, e2.characterInLineIndex = a2, e2.lineIndex = o2;
        return e2.index > r2 ? e2._chars.slice(r2, e2.index).join("") : null;
      }, this.Peek = (t6) => {
        const e3 = this.BeginRule(), n3 = t6();
        return this.CancelRule(e3), n3;
      }, this.ParseInt = () => {
        const t6 = this.index, e3 = this.characterInLineIndex, n3 = null !== this.ParseString("-");
        this.ParseCharactersFromString(" 	");
        const i2 = this.ParseCharactersFromCharSet(_tt.numbersCharacterSet);
        if (null === i2) return this.index = t6, this.characterInLineIndex = e3, null;
        let r2;
        return Number.isNaN(Number(i2)) ? (this.Error("Failed to read integer value: " + i2 + ". Perhaps it's out of the range of acceptable numbers ink supports? (" + Number.MIN_SAFE_INTEGER + " to " + Number.MAX_SAFE_INTEGER + ")"), null) : (r2 = Number(i2), n3 ? -r2 : r2);
      }, this.ParseFloat = () => {
        const t6 = this.index, e3 = this.characterInLineIndex, n3 = this.ParseInt();
        if (null !== n3 && null !== this.ParseString(".")) {
          const t7 = this.ParseCharactersFromCharSet(_tt.numbersCharacterSet);
          return Number(`${n3}.${t7}`);
        }
        return this.index = t6, this.characterInLineIndex = e3, null;
      }, this.ParseNewline = () => {
        const t6 = this.BeginRule();
        return this.ParseString("\r"), null === this.ParseString("\n") ? this.FailRule(t6) : this.SucceedRule(t6, "\n");
      };
      const n2 = this.PreProcessInputString(t5);
      this.state = new Z(), this._chars = t5 ? n2.split("") : [], this.inputString = n2;
    }
    get currentCharacter() {
      return this.index >= 0 && this.remainingLength > 0 ? this._chars[this.index] : "0";
    }
    PreProcessInputString(t5) {
      return t5;
    }
    get endOfInput() {
      return this.index >= this._chars.length;
    }
    get remainingString() {
      return this._chars.slice(this.index, this.index + this.remainingLength).join("");
    }
    get remainingLength() {
      return this._chars.length - this.index;
    }
    get lineIndex() {
      return this.state.lineIndex;
    }
    set lineIndex(t5) {
      this.state.lineIndex = t5;
    }
    set characterInLineIndex(t5) {
      this.state.characterInLineIndex = t5;
    }
    get characterInLineIndex() {
      return this.state.characterInLineIndex;
    }
    get index() {
      return this.state.characterIndex;
    }
    set index(t5) {
      this.state.characterIndex = t5;
    }
    ParseUntil(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null;
      const i2 = this.BeginRule(), r2 = new $();
      null !== e2 && (r2.set = /* @__PURE__ */ new Set([...r2.set.values(), ...e2.set.values()])), null !== n2 && (r2.set = /* @__PURE__ */ new Set([...r2.set.values(), ...n2.set.values()]));
      let s2 = "", a2 = null;
      for (; ; ) {
        const n3 = this.ParseUntilCharactersFromCharSet(r2);
        if (n3 && (s2 += n3), a2 = this.Peek(t5), null !== a2) break;
        {
          if (this.endOfInput) break;
          const t6 = this.currentCharacter;
          if (null !== e2 && e2.set.has(t6)) {
            s2 += t6, "\n" === t6 && (this.lineIndex += 1, this.characterInLineIndex = -1), this.index += 1, this.characterInLineIndex += 1;
            continue;
          }
          break;
        }
      }
      return s2.length > 0 ? this.SucceedRule(i2, String(s2)) : this.FailRule(i2);
    }
  };
  tt.ParseSuccess = Q, tt.numbersCharacterSet = new $("0123456789");
  var et = class extends tt {
    constructor() {
      super(...arguments), this._commentOrNewlineStartCharacter = new $("/\r\n"), this._commentBlockEndCharacter = new $("*"), this._newlineCharacters = new $("\n\r"), this.Process = () => {
        const t5 = this.Interleave(this.Optional(this.CommentsAndNewlines), this.Optional(this.MainInk));
        return null !== t5 ? t5.join("") : "";
      }, this.MainInk = () => this.ParseUntil(this.CommentsAndNewlines, this._commentOrNewlineStartCharacter, null), this.CommentsAndNewlines = () => {
        let t5 = this.Interleave(this.Optional(this.ParseNewline), this.Optional(this.ParseSingleComment));
        return null !== t5 ? t5.join("") : null;
      }, this.ParseSingleComment = () => this.OneOf([this.EndOfLineComment, this.BlockComment]), this.EndOfLineComment = () => null === this.ParseString("//") ? null : (this.ParseUntilCharactersFromCharSet(this._newlineCharacters), ""), this.BlockComment = () => {
        if (null === this.ParseString("/*")) return null;
        const t5 = this.lineIndex, e2 = this.ParseUntil(this.String("*/"), this._commentBlockEndCharacter, null);
        return this.endOfInput || this.ParseString("*/"), null != e2 ? "\n".repeat(this.lineIndex - t5) : null;
      };
    }
    PreProcessInputString(t5) {
      return t5;
    }
  };
  var nt = class extends c {
    constructor(t5, e2) {
      super(), this.initialCondition = t5, this.branches = e2, this._reJoinTarget = null, this.GenerateRuntimeObject = () => {
        const t6 = new k();
        this.initialCondition && t6.AddContent(this.initialCondition.runtimeObject);
        for (const e3 of this.branches) {
          const n2 = e3.runtimeObject;
          t6.AddContent(n2);
        }
        return null === this.initialCondition || null === this.branches[0].ownExpression || this.branches[this.branches.length - 1].isElse || t6.AddContent(D.PopEvaluatedValue()), this._reJoinTarget = D.NoOp(), t6.AddContent(this._reJoinTarget), t6;
      }, this.initialCondition && this.AddContent(this.initialCondition), null !== this.branches && this.AddContent(this.branches);
    }
    get typeName() {
      return "Conditional";
    }
    ResolveReferences(t5) {
      const e2 = this._reJoinTarget.path;
      for (const t6 of this.branches) {
        if (!t6.returnDivert) throw new Error();
        t6.returnDivert.targetPath = e2;
      }
      super.ResolveReferences(t5);
    }
  };
  var it = class extends c {
    constructor(t5) {
      super(), this.text = t5, this.GenerateRuntimeObject = () => new O(this.text), this.toString = () => this.text;
    }
    get typeName() {
      return "Text";
    }
  };
  var rt = class extends c {
    get constantName() {
      var t5;
      return null === (t5 = this.constantIdentifier) || void 0 === t5 ? void 0 : t5.name;
    }
    get expression() {
      if (!this._expression) throw new Error();
      return this._expression;
    }
    constructor(t5, e2) {
      super(), this._expression = null, this.GenerateRuntimeObject = () => null, this.constantIdentifier = t5, e2 && (this._expression = this.AddContent(e2));
    }
    get typeName() {
      return "CONST";
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5), t5.CheckForNamingCollisions(this, this.constantIdentifier, J.Var);
    }
  };
  var st;
  !(function(t5) {
    t5[t5.Story = 0] = "Story", t5[t5.Knot = 1] = "Knot", t5[t5.Stitch = 2] = "Stitch", t5[t5.WeavePoint = 3] = "WeavePoint";
  })(st || (st = {}));
  var at = class extends c {
    get name() {
      var t5;
      return (null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name) || null;
    }
    get runtimeContainer() {
      return this.runtimeObject;
    }
    constructor(t5, e2) {
      super(), this.indentationDepth = e2, this.GenerateRuntimeObject = () => {
        const t6 = new k();
        if (t6.name = this.name, this.story.countAllVisits && (t6.visitsShouldBeCounted = true), t6.countingAtStartOnly = true, this.content) for (const e3 of this.content) t6.AddContent(e3.runtimeObject);
        return t6;
      }, this.toString = () => {
        var t6, e3;
        return "- " + ((null === (t6 = this.identifier) || void 0 === t6 ? void 0 : t6.name) ? "(" + (null === (e3 = this.identifier) || void 0 === e3 ? void 0 : e3.name) + ")" : "gather");
      }, t5 && (this.identifier = t5);
    }
    get typeName() {
      return "Gather";
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5), this.identifier && (this.identifier.name || "").length > 0 && t5.CheckForNamingCollisions(this, this.identifier, J.SubFlowAndWeave);
    }
  };
  var ot = class {
    get baseTargetLevel() {
      return this.baseLevelIsAmbiguous ? st.Story : this._baseTargetLevel;
    }
    get baseLevelIsAmbiguous() {
      return !this._baseTargetLevel;
    }
    get firstComponent() {
      return null != this.components && this.components.length ? this.components[0].name : null;
    }
    get numberOfComponents() {
      return this.components ? this.components.length : 0;
    }
    get dotSeparatedComponents() {
      return null == this._dotSeparatedComponents && (this._dotSeparatedComponents = (this.components ? this.components : []).map(((t5) => t5.name)).filter(u).join(".")), this._dotSeparatedComponents;
    }
    constructor(t5, e2) {
      this._dotSeparatedComponents = null, this.toString = () => null === this.components || 0 === this.components.length ? this.baseTargetLevel === st.WeavePoint ? "-> <next gather point>" : "<invalid Path>" : `-> ${this.dotSeparatedComponents}`, this.ResolveFromContext = (t6) => {
        if (null == this.components || 0 == this.components.length) return null;
        let e3 = this.ResolveBaseTarget(t6);
        return null === e3 ? null : this.components.length > 1 ? this.ResolveTailComponents(e3) : e3;
      }, this.ResolveBaseTarget = (t6) => {
        const e3 = this.firstComponent;
        let n2 = t6;
        for (; n2; ) {
          const i2 = n2 === t6, r2 = this.GetChildFromContext(n2, e3, null, i2);
          if (r2) return r2;
          n2 = n2.parent;
        }
        return null;
      }, this.ResolveTailComponents = (t6) => {
        let e3 = t6;
        if (!this.components) return null;
        for (let t7 = 1; t7 < this.components.length; ++t7) {
          const n2 = this.components[t7].name;
          let i2, s2 = r(e3, ct);
          if (i2 = null !== s2 ? s2.flowLevel + 1 : st.WeavePoint, e3 = this.GetChildFromContext(e3, n2, i2), null === e3) break;
        }
        return e3;
      }, this.GetChildFromContext = function(t6, e3, n2) {
        let i2 = arguments.length > 3 && void 0 !== arguments[3] && arguments[3];
        const s2 = null === n2, a2 = r(t6, xt);
        if (e3 && null !== a2 && (s2 || n2 === st.WeavePoint)) return a2.WeavePointNamed(e3);
        let o2 = r(t6, ct);
        if (e3 && null !== o2) {
          const t7 = i2 || o2.flowLevel === st.Knot;
          return o2.ContentWithNameAtLevel(e3, n2, t7);
        }
        return null;
      }, Object.values(st).includes(t5) ? (this._baseTargetLevel = t5, this.components = e2 || []) : Array.isArray(t5) ? (this._baseTargetLevel = null, this.components = t5 || []) : (this._baseTargetLevel = null, this.components = [t5]);
    }
    get typeName() {
      return "Path";
    }
  };
  var lt = class extends c {
    constructor() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      super(), this.returnedExpression = null, this.GenerateRuntimeObject = () => {
        const t6 = new k();
        return this.returnedExpression ? t6.AddContent(this.returnedExpression.runtimeObject) : (t6.AddContent(D.EvalStart()), t6.AddContent(new V()), t6.AddContent(D.EvalEnd())), t6.AddContent(D.PopFunction()), t6;
      }, t5 && (this.returnedExpression = this.AddContent(t5));
    }
    get typeName() {
      return "ReturnType";
    }
  };
  function ht(t5) {
    let e2 = t5.parent;
    for (; e2; ) {
      if (e2.hasOwnProperty("iamFlowbase") && e2.iamFlowbase()) return e2;
      e2 = e2.parent;
    }
    return null;
  }
  var ut = class _ut {
    constructor(t5) {
      this.debugMetadata = null, this.toString = () => this.name || "undefined identifer", this.name = t5;
    }
    get typeName() {
      return "Identifier";
    }
    static Done() {
      return new _ut("DONE");
    }
  };
  var ct = class _ct extends c {
    get hasParameters() {
      return null !== this.args && this.args.length > 0;
    }
    get subFlowsByName() {
      return this._subFlowsByName;
    }
    get typeName() {
      return this.isFunction ? "Function" : String(this.flowLevel);
    }
    get name() {
      var t5;
      return (null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name) || null;
    }
    constructor(t5) {
      var e2;
      let n2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null, s2 = arguments.length > 3 && void 0 !== arguments[3] && arguments[3], a2 = arguments.length > 4 && void 0 !== arguments[4] && arguments[4];
      super(), e2 = this, this.isFunction = s2, this._rootWeave = null, this._subFlowsByName = /* @__PURE__ */ new Map(), this._startingSubFlowDivert = null, this._startingSubFlowRuntime = null, this._firstChildFlow = null, this.variableDeclarations = /* @__PURE__ */ new Map(), this.identifier = null, this.args = null, this.iamFlowbase = () => true, this.SplitWeaveAndSubFlowContent = (t6, e3) => {
        var n3, i3;
        const s3 = [], a3 = [];
        this._subFlowsByName = /* @__PURE__ */ new Map();
        for (const e4 of t6) {
          const t7 = r(e4, _ct);
          t7 ? (null === this._firstChildFlow && (this._firstChildFlow = t7), a3.push(e4), (null === (n3 = t7.identifier) || void 0 === n3 ? void 0 : n3.name) && this._subFlowsByName.set(null === (i3 = t7.identifier) || void 0 === i3 ? void 0 : i3.name, t7)) : s3.push(e4);
        }
        e3 && s3.push(new at(null, 1), new vt(new ot(ut.Done())));
        const o2 = [];
        return s3.length > 0 && (this._rootWeave = new xt(s3, 0), o2.push(this._rootWeave)), a3.length > 0 && o2.push(...a3), o2;
      }, this.ResolveVariableWithName = (t6, e3) => {
        var n3;
        const i3 = {}, r2 = null === e3 ? this : ht(e3);
        if (r2) {
          if (null !== r2.args) {
            for (const e4 of r2.args) if ((null === (n3 = e4.identifier) || void 0 === n3 ? void 0 : n3.name) === t6) return i3.found = true, i3.isArgument = true, i3.ownerFlow = r2, i3;
          }
          if (r2 !== this.story && r2.variableDeclarations.has(t6)) return i3.found = true, i3.ownerFlow = r2, i3.isTemporary = true, i3;
        }
        return this.story.variableDeclarations.has(t6) ? (i3.found = true, i3.ownerFlow = this.story, i3.isGlobal = true, i3) : (i3.found = false, i3);
      }, this.AddNewVariableDeclaration = (t6) => {
        const e3 = t6.variableName;
        if (this.variableDeclarations.has(e3)) {
          const n3 = this.variableDeclarations.get(e3);
          let i3 = "";
          return n3.debugMetadata && (i3 = ` (${n3.debugMetadata})`), void this.Error(`found declaration variable '${e3}' that was already declared${i3}`, t6, false);
        }
        this.variableDeclarations.set(t6.variableName, t6);
      }, this.ResolveWeavePointNaming = () => {
        this._rootWeave && this._rootWeave.ResolveWeavePointNaming();
        for (const [, t6] of this._subFlowsByName) t6.hasOwnProperty("ResolveWeavePointNaming") && t6.ResolveWeavePointNaming();
      }, this.GenerateRuntimeObject = () => {
        var t6;
        let e3 = null;
        this.isFunction ? this.CheckForDisallowedFunctionFlowControl() : this.flowLevel !== st.Knot && this.flowLevel !== st.Stitch || (e3 = this.Find(lt)(), null !== e3 && this.Error(`Return statements can only be used in knots that are declared as functions: == function ${this.identifier} ==`, e3));
        const n3 = new k();
        n3.name = null === (t6 = this.identifier) || void 0 === t6 ? void 0 : t6.name, this.story.countAllVisits && (n3.visitsShouldBeCounted = true), this.GenerateArgumentVariableAssignments(n3);
        let i3 = 0;
        for (; null !== this.content && i3 < this.content.length; ) {
          const t7 = this.content[i3];
          if (t7 instanceof _ct) {
            const e4 = t7, r2 = e4.runtimeObject;
            0 !== i3 || e4.hasParameters || this.flowLevel !== st.Knot || (this._startingSubFlowDivert = new H(), n3.AddContent(this._startingSubFlowDivert), this._startingSubFlowRuntime = r2);
            const s3 = r2, a3 = n3.namedContent.get(s3.name) || null;
            if (a3) {
              const t8 = `${this.GetType()} already contains flow named '${s3.name}' (at ${a3.debugMetadata})`;
              this.Error(t8, e4);
            }
            n3.AddToNamedContentOnly(s3);
          } else t7 && n3.AddContent(t7.runtimeObject);
          i3 += 1;
        }
        return this.flowLevel === st.Story || this.isFunction || null === this._rootWeave || null !== e3 || this._rootWeave.ValidateTermination(this.WarningInTermination), n3;
      }, this.GenerateArgumentVariableAssignments = (t6) => {
        var e3;
        if (null !== this.args && 0 !== this.args.length) for (let n3 = this.args.length - 1; n3 >= 0; --n3) {
          const i3 = (null === (e3 = this.args[n3].identifier) || void 0 === e3 ? void 0 : e3.name) || null, r2 = new z(i3, true);
          t6.AddContent(r2);
        }
      }, this.ContentWithNameAtLevel = function(t6) {
        let n3 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, i3 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
        var r2;
        if ((n3 === e2.flowLevel || null === n3) && t6 === (null === (r2 = e2.identifier) || void 0 === r2 ? void 0 : r2.name)) return e2;
        if (n3 === st.WeavePoint || null === n3) {
          let r3 = null;
          if (e2._rootWeave && (r3 = e2._rootWeave.WeavePointNamed(t6), r3)) return r3;
          if (n3 === st.WeavePoint) return i3 ? e2.DeepSearchForAnyLevelContent(t6) : null;
        }
        if (null !== n3 && n3 < e2.flowLevel) return null;
        let s3 = e2._subFlowsByName.get(t6) || null;
        return !s3 || null !== n3 && n3 !== s3.flowLevel ? i3 ? e2.DeepSearchForAnyLevelContent(t6) : null : s3;
      }, this.DeepSearchForAnyLevelContent = (t6) => {
        const e3 = this.ContentWithNameAtLevel(t6, st.WeavePoint, false);
        if (e3) return e3;
        for (const [, e4] of this._subFlowsByName) {
          const n3 = e4.ContentWithNameAtLevel(t6, null, true);
          if (n3) return n3;
        }
        return null;
      }, this.CheckForDisallowedFunctionFlowControl = () => {
        this.flowLevel !== st.Knot && this.Error("Functions cannot be stitches - i.e. they should be defined as '== function myFunc ==' rather than internal to another knot.");
        for (const [t7, e4] of this._subFlowsByName) this.Error(`Functions may not contain stitches, but saw '${t7}' within the function '${this.identifier}'`, e4);
        if (!this._rootWeave) throw new Error();
        const t6 = this._rootWeave.FindAll(vt)();
        for (const e4 of t6) e4.isFunctionCall || e4.parent instanceof Ct || this.Error(`Functions may not contain diverts, but saw '${e4}'`, e4);
        const e3 = this._rootWeave.FindAll(X)();
        for (const t7 of e3) this.Error(`Functions may not contain choices, but saw '${t7}'`, t7);
      }, this.WarningInTermination = (t6) => {
        let e3 = "Apparent loose end exists where the flow runs out. Do you need a '-> DONE' statement, choice or divert?";
        t6.parent === this._rootWeave && this._firstChildFlow && (e3 = `${e3} Note that if you intend to enter '${this._firstChildFlow.identifier}' next, you need to divert to it explicitly.`);
        const n3 = r(t6, vt);
        n3 && n3.isTunnel && (e3 += ` When final tunnel to '${n3.target} ->' returns it won't have anywhere to go.`), this.Warning(e3, t6);
      }, this.toString = () => `${this.typeName} '${this.identifier}'`, this.identifier = t5, this.args = i2, null === n2 && (n2 = []), this.PreProcessTopLevelObjects(n2), n2 = this.SplitWeaveAndSubFlowContent(n2, "Story" == this.GetType() && !a2), this.AddContent(n2);
    }
    PreProcessTopLevelObjects(t5) {
    }
    ResolveReferences(t5) {
      var e2, n2;
      if (this._startingSubFlowDivert) {
        if (!this._startingSubFlowRuntime) throw new Error();
        this._startingSubFlowDivert.targetPath = this._startingSubFlowRuntime.path;
      }
      if (super.ResolveReferences(t5), null !== this.args) {
        for (const e3 of this.args) t5.CheckForNamingCollisions(this, e3.identifier, J.Arg, "argument");
        for (let t6 = 0; t6 < this.args.length; t6 += 1) for (let i2 = t6 + 1; i2 < this.args.length; i2 += 1) (null === (e2 = this.args[t6].identifier) || void 0 === e2 ? void 0 : e2.name) == (null === (n2 = this.args[i2].identifier) || void 0 === n2 ? void 0 : n2.name) && this.Error(`Multiple arguments with the same name: '${this.args[t6].identifier}'`);
      }
      if (this.flowLevel !== st.Story) {
        const e3 = this.flowLevel === st.Knot ? J.Knot : J.SubFlowAndWeave;
        t5.CheckForNamingCollisions(this, this.identifier, e3);
      }
    }
  };
  var dt = class extends c {
    get runtimeContainer() {
      return this.runtimeObject;
    }
    constructor(t5) {
      super(), this.dontFlatten = false, this.TrimTrailingWhitespace = () => {
        for (let t6 = this.content.length - 1; t6 >= 0; --t6) {
          const e3 = r(this.content[t6], it);
          if (null === e3) break;
          if (e3.text = e3.text.replace(new RegExp(/[ \t]/g), ""), 0 !== e3.text.length) break;
          this.content.splice(t6, 1);
        }
      }, this.GenerateRuntimeObject = () => {
        const t6 = new k();
        if (null !== this.content) for (const e3 of this.content) {
          const n3 = e3.runtimeObject;
          n3 && t6.AddContent(n3);
        }
        return this.dontFlatten && this.story.DontFlattenContainer(t6), t6;
      }, this.toString = () => `ContentList(${this.content.join(", ")})`, t5 && this.AddContent(t5);
      for (var e2 = arguments.length, n2 = new Array(e2 > 1 ? e2 - 1 : 0), i2 = 1; i2 < e2; i2++) n2[i2 - 1] = arguments[i2];
      n2 && this.AddContent(n2);
    }
    get typeName() {
      return "ContentList";
    }
  };
  var pt = class extends S {
    get containerForCount() {
      return null === this.pathForCount ? null : this.ResolvePath(this.pathForCount).container;
    }
    get pathStringForCount() {
      return null === this.pathForCount ? null : this.CompactPathString(this.pathForCount);
    }
    set pathStringForCount(t5) {
      this.pathForCount = null === t5 ? null : new p(t5);
    }
    constructor() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      super(), this.pathForCount = null, this.name = t5;
    }
    toString() {
      if (null != this.name) return "var(" + this.name + ")";
      return "read_count(" + this.pathStringForCount + ")";
    }
  };
  var mt = class extends L {
    get name() {
      return this.path.join(".");
    }
    get path() {
      return this.pathIdentifiers.map(((t5) => t5.name)).filter(u);
    }
    get identifier() {
      if (!this.pathIdentifiers || 0 == this.pathIdentifiers.length) return null;
      const t5 = this.path.join(".");
      return new ut(t5);
    }
    get runtimeVarRef() {
      return this._runtimeVarRef;
    }
    constructor(t5) {
      super(), this.pathIdentifiers = t5, this._runtimeVarRef = null, this.isConstantReference = false, this.isListItemReference = false, this.GenerateIntoContainer = (t6) => {
        let e2 = this.story.constants.get(this.name);
        if (e2) return e2.GenerateConstantIntoContainer(t6), void (this.isConstantReference = true);
        if (this._runtimeVarRef = new pt(this.name), 1 === this.path.length || 2 === this.path.length) {
          let t7 = "", e3 = "";
          1 === this.path.length ? t7 = this.path[0] : (e3 = this.path[0], t7 = this.path[1]);
          this.story.ResolveListItem(e3, t7, this) && (this.isListItemReference = true);
        }
        t6.AddContent(this._runtimeVarRef);
      }, this.toString = () => `{${this.path.join(".")}}`;
    }
    get typeName() {
      return "ref";
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), this.isConstantReference || this.isListItemReference) return;
      const e2 = new ot(this.pathIdentifiers), n2 = e2.ResolveFromContext(this);
      if (n2) {
        if (!n2.containerForCounting) throw new Error();
        if (n2.containerForCounting.visitsShouldBeCounted = true, null === this._runtimeVarRef) return;
        this._runtimeVarRef.pathForCount = n2.runtimePath, this._runtimeVarRef.name = null;
        let t6 = r(n2, ct);
        t6 && t6.isFunction && (this.parent instanceof xt || this.parent instanceof dt || this.parent instanceof ct) && this.Warning(`'${t6.identifier}' being used as read count rather than being called as function. Perhaps you intended to write ${t6.identifier}()`);
      } else {
        if (this.path.length > 1) {
          let t6 = `Could not find target for read count: ${e2}`;
          return this.path.length <= 2 && (t6 += `, or couldn't find list item with the name ${this.path.join(",")}`), void this.Error(t6);
        }
        t5.ResolveVariableWithName(this.name, this).found || this.Error(`Unresolved variable: ${this.name}`, this);
      }
    }
  };
  var ft = class _ft extends L {
    get proxyDivert() {
      return this._proxyDivert;
    }
    get name() {
      return this._proxyDivert.target.firstComponent || "";
    }
    get args() {
      return this._proxyDivert.args;
    }
    get runtimeDivert() {
      return this._proxyDivert.runtimeDivert;
    }
    get isChoiceCount() {
      return "CHOICE_COUNT" === this.name;
    }
    get isTurns() {
      return "TURNS" === this.name;
    }
    get isTurnsSince() {
      return "TURNS_SINCE" === this.name;
    }
    get isRandom() {
      return "RANDOM" === this.name;
    }
    get isSeedRandom() {
      return "SEED_RANDOM" === this.name;
    }
    get isListRange() {
      return "LIST_RANGE" === this.name;
    }
    get isListRandom() {
      return "LIST_RANDOM" === this.name;
    }
    get isReadCount() {
      return "READ_COUNT" === this.name;
    }
    constructor(t5, e2) {
      super(), this._divertTargetToCount = null, this._variableReferenceToCount = null, this.shouldPopReturnedValue = false, this.GenerateIntoContainer = (t6) => {
        const e3 = this.story.ResolveList(this.name);
        let n2 = false;
        if (this.isChoiceCount) this.args.length > 0 && this.Error("The CHOICE_COUNT() function shouldn't take any arguments"), t6.AddContent(D.ChoiceCount());
        else if (this.isTurns) this.args.length > 0 && this.Error("The TURNS() function shouldn't take any arguments"), t6.AddContent(D.Turns());
        else if (this.isTurnsSince || this.isReadCount) {
          const e4 = r(this.args[0], Ct), n3 = r(this.args[0], mt);
          if (1 !== this.args.length || null === e4 && null === n3) return void this.Error(`The ${this.name}() function should take one argument: a divert target to the target knot, stitch, gather or choice you want to check. e.g. TURNS_SINCE(-> myKnot)`);
          e4 ? (this._divertTargetToCount = e4, this.AddContent(this._divertTargetToCount), this._divertTargetToCount.GenerateIntoContainer(t6)) : n3 && (this._variableReferenceToCount = n3, this.AddContent(this._variableReferenceToCount), this._variableReferenceToCount.GenerateIntoContainer(t6)), this.isTurnsSince ? t6.AddContent(D.TurnsSince()) : t6.AddContent(D.ReadCount());
        } else if (this.isRandom) {
          2 !== this.args.length && this.Error("RANDOM should take 2 parameters: a minimum and a maximum integer");
          for (let e4 = 0; e4 < this.args.length; e4 += 1) {
            const n3 = r(this.args[e4], B);
            if (n3 && !n3.isInt()) {
              const t7 = 0 === e4 ? "minimum" : "maximum";
              this.Error(`RANDOM's ${t7} parameter should be an integer`);
            }
            this.args[e4].GenerateIntoContainer(t6);
          }
          t6.AddContent(D.Random());
        } else if (this.isSeedRandom) {
          1 !== this.args.length && this.Error("SEED_RANDOM should take 1 parameter - an integer seed");
          const e4 = r(this.args[0], B);
          e4 && !e4.isInt() && this.Error("SEED_RANDOM's parameter should be an integer seed"), this.args[0].GenerateIntoContainer(t6), t6.AddContent(D.SeedRandom());
        } else if (this.isListRange) {
          3 !== this.args.length && this.Error("LIST_RANGE should take 3 parameters - a list, a min and a max");
          for (let e4 = 0; e4 < this.args.length; e4 += 1) this.args[e4].GenerateIntoContainer(t6);
          t6.AddContent(D.ListRange());
        } else if (this.isListRandom) 1 !== this.args.length && this.Error("LIST_RANDOM should take 1 parameter - a list"), this.args[0].GenerateIntoContainer(t6), t6.AddContent(D.ListRandom());
        else if (j.CallExistsWithName(this.name)) {
          const e4 = j.CallWithName(this.name);
          if (e4.numberOfParameters !== this.args.length) {
            let t7 = `${_ft.name} should take ${e4.numberOfParameters} parameter`;
            e4.numberOfParameters > 1 && (t7 += "s"), this.Error(t7);
          }
          for (let e5 = 0; e5 < this.args.length; e5 += 1) this.args[e5].GenerateIntoContainer(t6);
          t6.AddContent(j.CallWithName(this.name));
        } else if (null !== e3) if (this.args.length > 1 && this.Error("Can currently only construct a list from one integer (or an empty list from a given list definition)"), 1 === this.args.length) t6.AddContent(new O(this.name)), this.args[0].GenerateIntoContainer(t6), t6.AddContent(D.ListFromInt());
        else {
          const e4 = new w();
          e4.SetInitialOriginName(this.name), t6.AddContent(new W(e4));
        }
        else t6.AddContent(this._proxyDivert.runtimeObject), n2 = true;
        n2 || this.content.splice(this.content.indexOf(this._proxyDivert), 1), this.shouldPopReturnedValue && t6.AddContent(D.PopEvaluatedValue());
      }, this.toString = () => {
        const t6 = this.args.join(", ");
        return `${this.name}(${t6})`;
      }, this._proxyDivert = new vt(new ot(t5), e2), this._proxyDivert.isFunctionCall = true, this.AddContent(this._proxyDivert);
    }
    get typeName() {
      return "FunctionCall";
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), !this.content.includes(this._proxyDivert) && null !== this.args) for (const e2 of this.args) e2.ResolveReferences(t5);
      if (this._divertTargetToCount) {
        const t6 = this._divertTargetToCount.divert, e2 = null != t6.runtimeDivert.variableDivertName;
        if (e2) return void this.Error(`When getting the TURNS_SINCE() of a variable target, remove the '->' - i.e. it should just be TURNS_SINCE(${t6.runtimeDivert.variableDivertName})`);
        const n2 = t6.targetContent;
        if (null === n2) e2 || this.Error(`Failed to find target for TURNS_SINCE: '${t6.target}'`);
        else {
          if (!n2.containerForCounting) throw new Error();
          n2.containerForCounting.turnIndexShouldBeCounted = true;
        }
      } else if (this._variableReferenceToCount) {
        const t6 = this._variableReferenceToCount.runtimeVarRef;
        if (!t6) throw new Error();
        null !== t6.pathForCount && this.Error(`Should be '${_ft.name}'(-> '${this._variableReferenceToCount.name}). Usage without the '->' only makes sense for variable targets.`);
      }
    }
  };
  ft.IsBuiltIn = (t5) => !!j.CallExistsWithName(t5) || ("CHOICE_COUNT" === t5 || "TURNS_SINCE" === t5 || "TURNS" === t5 || "RANDOM" === t5 || "SEED_RANDOM" === t5 || "LIST_VALUE" === t5 || "LIST_RANDOM" === t5 || "READ_COUNT" === t5);
  var gt = class extends L {
    get subExpressions() {
      return this.content;
    }
    constructor(t5) {
      super(), this.GenerateIntoContainer = (t6) => {
        let e2 = true;
        for (const n2 of this.subExpressions) n2.GenerateIntoContainer(t6), e2 || t6.AddContent(j.CallWithName("&&")), e2 = false;
      }, this.AddContent(t5);
    }
    get typeName() {
      return "MultipleConditionExpression";
    }
  };
  var Ct = class _Ct extends L {
    get runtimeDivert() {
      if (!this._runtimeDivert) throw new Error();
      return this._runtimeDivert;
    }
    get runtimeDivertTargetValue() {
      if (!this._runtimeDivertTargetValue) throw new Error();
      return this._runtimeDivertTargetValue;
    }
    constructor(t5) {
      super(), this._runtimeDivert = null, this._runtimeDivertTargetValue = null, this.GenerateIntoContainer = (t6) => {
        this.divert.GenerateRuntimeObject(), this._runtimeDivert = this.divert.runtimeDivert, this._runtimeDivertTargetValue = new I(), t6.AddContent(this.runtimeDivertTargetValue);
      }, this.Equals = (t6) => {
        const e2 = r(t6, _Ct);
        if (!e2 || !this.divert.target || !e2.divert.target) return false;
        return this.divert.target.dotSeparatedComponents === e2.divert.target.dotSeparatedComponents;
      }, this.divert = this.AddContent(t5);
    }
    get typeName() {
      return "DivertTarget";
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), this.divert.isDone || this.divert.isEnd) return void this.Error("Can't use -> DONE or -> END as variable divert targets", this);
      let e2 = this;
      for (; e2 && e2 instanceof L; ) {
        let t6 = false, n3 = false;
        const i2 = e2.parent;
        if (i2 instanceof G) {
          const e3 = i2;
          "==" !== e3.opName && "!=" !== e3.opName ? t6 = true : (e3.leftExpression instanceof _Ct || e3.leftExpression instanceof mt) && (e3.rightExpression instanceof _Ct || e3.rightExpression instanceof mt) || (t6 = true), n3 = true;
        } else if (i2 instanceof ft) {
          const e3 = i2;
          e3.isTurnsSince || e3.isReadCount || (t6 = true), n3 = true;
        } else (i2 instanceof L || i2 instanceof gt || i2 instanceof X && i2.condition === e2 || i2 instanceof nt || i2 instanceof Pt) && (t6 = true, n3 = true);
        if (t6 && this.Error(`Can't use a divert target like that. Did you intend to call '${this.divert.target}' as a function: likeThis(), or check the read count: likeThis, with no arrows?`, this), n3) break;
        e2 = i2;
      }
      if (this.runtimeDivert.hasVariableTarget) {
        if (!this.divert.target) throw new Error();
        this.Error(`Since '${this.divert.target.dotSeparatedComponents}' is a variable, it shouldn't be preceded by '->' here.`);
      }
      this.runtimeDivert.targetPath && (this.runtimeDivertTargetValue.targetPath = this.runtimeDivert.targetPath);
      let n2 = this.divert.targetContent;
      if (null !== n2) {
        let t6 = n2.containerForCounting;
        if (null !== t6) {
          const e4 = r(this.parent, ft);
          e4 && e4.isTurnsSince || (t6.visitsShouldBeCounted = true), t6.turnIndexShouldBeCounted = true;
        }
        let e3 = r(n2, ct);
        if (null != e3 && null !== e3.args) for (const t7 of e3.args) t7.isByReference && this.Error(`Can't store a divert target to a knot or function that has by-reference arguments ('${e3.identifier}' has 'ref ${t7.identifier}').`);
      }
    }
  };
  var vt = class extends c {
    get runtimeDivert() {
      if (!this._runtimeDivert) throw new Error();
      return this._runtimeDivert;
    }
    set runtimeDivert(t5) {
      this._runtimeDivert = t5;
    }
    get isEnd() {
      return Boolean(this.target && "END" === this.target.dotSeparatedComponents);
    }
    get isDone() {
      return Boolean(this.target && "DONE" === this.target.dotSeparatedComponents);
    }
    constructor(t5, e2) {
      super(), this.args = [], this.target = null, this.targetContent = null, this._runtimeDivert = null, this.isFunctionCall = false, this.isEmpty = false, this.isTunnel = false, this.isThread = false, this.GenerateRuntimeObject = () => {
        if (this.isEnd) return D.End();
        if (this.isDone) return D.Done();
        this.runtimeDivert = new H(), this.ResolveTargetContent(), this.CheckArgumentValidity();
        const t6 = null !== this.args && this.args.length > 0;
        if (t6 || this.isFunctionCall || this.isTunnel || this.isThread) {
          const e3 = new k();
          if (t6) {
            this.isFunctionCall || e3.AddContent(D.EvalStart());
            let t7 = null;
            this.targetContent && (t7 = this.targetContent.args);
            for (let n2 = 0; n2 < this.args.length; ++n2) {
              const i2 = this.args[n2];
              let s2 = null;
              if (t7 && n2 < t7.length && (s2 = t7[n2]), s2 && s2.isByReference) {
                const t8 = r(i2, mt);
                if (!t8) {
                  this.Error(`Expected variable name to pass by reference to 'ref ${s2.identifier}' but saw ${i2}`);
                  break;
                }
                const n3 = new ot(t8.pathIdentifiers);
                if (n3.ResolveFromContext(this)) {
                  this.Error(`can't pass a read count by reference. '${n3.dotSeparatedComponents}' is a knot/stitch/label, but '${this.target.dotSeparatedComponents}' requires the name of a VAR to be passed.`);
                  break;
                }
                const a2 = new F(t8.name);
                e3.AddContent(a2);
              } else i2.GenerateIntoContainer(e3);
            }
            this.isFunctionCall || e3.AddContent(D.EvalEnd());
          }
          return this.isThread ? e3.AddContent(D.StartThread()) : (this.isFunctionCall || this.isTunnel) && (this.runtimeDivert.pushesToStack = true, this.runtimeDivert.stackPushType = this.isFunctionCall ? g.Function : g.Tunnel), e3.AddContent(this.runtimeDivert), e3;
        }
        return this.runtimeDivert;
      }, this.PathAsVariableName = () => this.target ? this.target.firstComponent : null, this.ResolveTargetContent = () => {
        if (!this.isEmpty && !this.isEnd && null === this.targetContent) {
          let t6 = this.PathAsVariableName();
          if (null !== t6) {
            const e3 = r(ht(this), ct);
            if (e3) {
              const n2 = e3.ResolveVariableWithName(t6, this);
              if (n2.found) {
                if (n2.isArgument && n2.ownerFlow && n2.ownerFlow.args) {
                  let e4 = n2.ownerFlow.args.find(((e5) => {
                    var n3;
                    return (null === (n3 = e5.identifier) || void 0 === n3 ? void 0 : n3.name) == t6;
                  }));
                  e4 && !e4.isDivertTarget && this.Error(`Since '${e4.identifier}' is used as a variable divert target (on ${this.debugMetadata}), it should be marked as: -> ${e4.identifier}`, n2.ownerFlow);
                }
                return void (this.runtimeDivert.variableDivertName = t6);
              }
            }
          }
          if (!this.target) throw new Error();
          this.targetContent = this.target.ResolveFromContext(this);
        }
      }, this.CheckArgumentValidity = () => {
        if (this.isEmpty) return;
        let t6 = 0;
        if (null !== this.args && this.args.length > 0 && (t6 = this.args.length), null === this.targetContent) return;
        const e3 = r(this.targetContent, ct);
        if (!(0 !== t6 || null !== e3 && e3.hasParameters)) return;
        if (null === e3 && t6 > 0) return void this.Error("target needs to be a knot or stitch in order to pass arguments");
        if (null !== e3 && (null === e3.args || !e3.args && t6 > 0)) return void this.Error(`target (${e3.name}) doesn't take parameters`);
        if (this.parent instanceof Ct) return void (t6 > 0 && this.Error("can't store arguments in a divert target variable"));
        const n2 = e3.args.length;
        if (n2 !== t6) {
          let i2;
          return i2 = 0 === t6 ? "but there weren't any passed to it" : t6 < n2 ? `but only got ${t6}` : `but got ${t6}`, void this.Error(`to '${e3.identifier}' requires ${n2} arguments, ${i2}`);
        }
        for (let t7 = 0; t7 < n2; ++t7) {
          const n3 = e3.args[t7], i2 = this.args[t7];
          if (n3.isDivertTarget) {
            let t8 = r(i2, mt);
            if (i2 instanceof Ct || null !== t8) {
              if (t8) {
                const e4 = new ot(t8.pathIdentifiers);
                e4.ResolveFromContext(t8) && this.Error(`Passing read count of '${e4.dotSeparatedComponents}' instead of a divert target. You probably meant '${e4}'`);
              }
            } else this.Error(`Target '${e3.identifier}' expects a divert target for the parameter named -> ${n3.identifier} but saw ${i2}`, i2);
          }
        }
        null !== e3 || this.Error("Can't call as a function or with arguments unless it's a knot or stitch");
      }, this.CheckExternalArgumentValidity = (t6) => {
        const e3 = this.target ? this.target.firstComponent : null, n2 = t6.externals.get(e3);
        if (!n2) throw new Error("external not found");
        const i2 = n2.argumentNames.length;
        let r2 = 0;
        this.args && (r2 = this.args.length), r2 !== i2 && this.Error(`incorrect number of arguments sent to external function '${e3}'. Expected ${i2} but got ${r2}`);
      }, this.toString = () => {
        let t6 = "";
        return null === this.target ? "-> <empty divert>" : (t6 += this.target.toString(), this.isTunnel && (t6 += " ->"), this.isFunctionCall && (t6 += " ()"), t6);
      }, t5 && (this.target = t5), e2 && (this.args = e2, this.AddContent(e2));
    }
    get typeName() {
      return "Divert";
    }
    ResolveReferences(t5) {
      if (this.isEmpty || this.isEnd || this.isDone) return;
      if (!this.runtimeDivert) throw new Error();
      this.targetContent && (this.runtimeDivert.targetPath = this.targetContent.runtimePath), super.ResolveReferences(t5);
      let e2 = r(this.targetContent, ct);
      e2 && (!e2.isFunction && this.isFunctionCall ? super.Error(`${e2.identifier} hasn't been marked as a function, but it's being called as one. Do you need to declare the knot as '== function ${e2.identifier} =='?`) : !e2.isFunction || this.isFunctionCall || this.parent instanceof Ct || super.Error(e2.identifier + " can't be diverted to. It can only be called as a function since it's been marked as such: '" + e2.identifier + "(...)'"));
      const n2 = null !== this.targetContent;
      let i2 = false, s2 = false;
      if (!this.target) throw new Error();
      if (1 === this.target.numberOfComponents) {
        if (!this.target.firstComponent) throw new Error();
        if (i2 = ft.IsBuiltIn(this.target.firstComponent), s2 = t5.IsExternal(this.target.firstComponent), i2 || s2) return this.isFunctionCall || super.Error(`${this.target.firstComponent} must be called as a function: ~ ${this.target.firstComponent}()`), void (s2 && (this.runtimeDivert.isExternal = true, null !== this.args && (this.runtimeDivert.externalArgs = this.args.length), this.runtimeDivert.pushesToStack = false, this.runtimeDivert.targetPath = new p(this.target.firstComponent), this.CheckExternalArgumentValidity(t5)));
      }
      null == this.runtimeDivert.variableDivertName && (n2 || i2 || s2 || this.Error(`target not found: '${this.target}'`));
    }
    Error(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      e2 !== this && e2 ? super.Error(t5, e2) : this.isFunctionCall ? super.Error(`Function call ${t5}`, e2, n2) : super.Error(`Divert ${t5}`, e2, n2);
    }
  };
  var St = class {
    constructor(t5, e2) {
      this.divert = t5, this.targetRuntimeObj = e2;
    }
  };
  var yt = class {
    constructor(t5, e2) {
      this.divert = t5, this.targetContent = e2;
    }
  };
  var bt;
  !(function(t5) {
    t5[t5.Stopping = 1] = "Stopping", t5[t5.Cycle = 2] = "Cycle", t5[t5.Shuffle = 4] = "Shuffle", t5[t5.Once = 8] = "Once";
  })(bt || (bt = {}));
  var wt = class extends c {
    constructor(t5, e2) {
      super(), this.sequenceType = e2, this._sequenceDivertsToResolve = [], this.GenerateRuntimeObject = () => {
        const t6 = new k();
        t6.visitsShouldBeCounted = true, t6.countingAtStartOnly = true, this._sequenceDivertsToResolve = [], t6.AddContent(D.EvalStart()), t6.AddContent(D.VisitIndex());
        const e3 = (this.sequenceType & bt.Once) > 0, n2 = (this.sequenceType & bt.Cycle) > 0, i2 = (this.sequenceType & bt.Stopping) > 0, r2 = (this.sequenceType & bt.Shuffle) > 0;
        let s2 = this.sequenceElements.length;
        if (e3 && (s2 += 1), i2 || e3 ? (t6.AddContent(new P(s2 - 1)), t6.AddContent(j.CallWithName("MIN"))) : n2 && (t6.AddContent(new P(this.sequenceElements.length)), t6.AddContent(j.CallWithName("%"))), r2) {
          const n3 = D.NoOp();
          if (e3 || i2) {
            const e4 = i2 ? this.sequenceElements.length - 1 : this.sequenceElements.length;
            t6.AddContent(D.Duplicate()), t6.AddContent(new P(e4)), t6.AddContent(j.CallWithName("=="));
            const r4 = new H();
            r4.isConditional = true, t6.AddContent(r4), this.AddDivertToResolve(r4, n3);
          }
          let r3 = this.sequenceElements.length;
          i2 && (r3 -= 1), t6.AddContent(new P(r3)), t6.AddContent(D.SequenceShuffleIndex()), (e3 || i2) && t6.AddContent(n3);
        }
        t6.AddContent(D.EvalEnd());
        const a2 = D.NoOp();
        for (let e4 = 0; e4 < s2; e4 += 1) {
          t6.AddContent(D.EvalStart()), t6.AddContent(D.Duplicate()), t6.AddContent(new P(e4)), t6.AddContent(j.CallWithName("==")), t6.AddContent(D.EvalEnd());
          const n3 = new H();
          let i3;
          if (n3.isConditional = true, t6.AddContent(n3), e4 < this.sequenceElements.length) {
            i3 = this.sequenceElements[e4].runtimeObject;
          } else i3 = new k();
          i3.name = `s${e4}`, i3.InsertContent(D.PopEvaluatedValue(), 0);
          const r3 = new H();
          i3.AddContent(r3), t6.AddToNamedContentOnly(i3), this.AddDivertToResolve(n3, i3), this.AddDivertToResolve(r3, a2);
        }
        return t6.AddContent(a2), t6;
      }, this.AddDivertToResolve = (t6, e3) => {
        this._sequenceDivertsToResolve.push(new yt(t6, e3));
      }, this.sequenceType = e2, this.sequenceElements = [];
      for (const e3 of t5) {
        const t6 = e3.content;
        let n2 = null;
        n2 = null === t6 || 0 === t6.length ? e3 : new xt(t6), this.sequenceElements.push(n2), this.AddContent(n2);
      }
    }
    get typeName() {
      return "Sequence";
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5);
      for (const t6 of this._sequenceDivertsToResolve) t6.divert.targetPath = t6.targetContent.path;
    }
  };
  var _t = class extends c {
    constructor() {
      super(...arguments), this._overrideDivertTarget = null, this._divertAfter = null, this.GenerateRuntimeObject = () => {
        const t5 = new k();
        if (t5.AddContent(D.EvalStart()), this.divertAfter) {
          const e2 = this.divertAfter.GenerateRuntimeObject(), n2 = e2;
          if (n2) {
            const e3 = this.divertAfter.args;
            if (null !== e3 && e3.length > 0) {
              let e4 = -1, i3 = -1;
              for (let t6 = 0; t6 < n2.content.length; t6 += 1) {
                const r2 = n2.content[t6];
                r2 && (-1 == e4 && r2.commandType === D.CommandType.EvalStart ? e4 = t6 : r2.commandType === D.CommandType.EvalEnd && (i3 = t6));
              }
              for (let r2 = e4 + 1; r2 < i3; r2 += 1) {
                n2.content[r2].parent = null, t5.AddContent(n2.content[r2]);
              }
            }
          }
          let i2 = r(e2, H);
          if (null != i2 && i2.hasVariableTarget) {
            let e3 = new pt(i2.variableDivertName);
            t5.AddContent(e3);
          } else this._overrideDivertTarget = new I(), t5.AddContent(this._overrideDivertTarget);
        } else t5.AddContent(new V());
        return t5.AddContent(D.EvalEnd()), t5.AddContent(D.PopTunnel()), t5;
      }, this.toString = () => ` -> ${this._divertAfter}`;
    }
    get divertAfter() {
      return this._divertAfter;
    }
    set divertAfter(t5) {
      this._divertAfter = t5, this._divertAfter && this.AddContent(this._divertAfter);
    }
    get typeName() {
      return "TunnelOnwards";
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5), this.divertAfter && this.divertAfter.targetContent && (this._overrideDivertTarget.targetPath = this.divertAfter.targetContent.runtimePath);
    }
  };
  var Et = class {
    constructor(t5, e2) {
      this._name = t5 || "", this._items = null, this._itemNameToValues = e2 || /* @__PURE__ */ new Map();
    }
    get name() {
      return this._name;
    }
    get items() {
      if (null == this._items) {
        this._items = /* @__PURE__ */ new Map();
        for (let [t5, e2] of this._itemNameToValues) {
          let n2 = new b(this.name, t5);
          this._items.set(n2.serialized(), e2);
        }
      }
      return this._items;
    }
    ValueForItem(t5) {
      if (!t5.itemName) return 0;
      let e2 = this._itemNameToValues.get(t5.itemName);
      return void 0 !== e2 ? e2 : 0;
    }
    ContainsItem(t5) {
      return !!t5.itemName && (t5.originName == this.name && this._itemNameToValues.has(t5.itemName));
    }
    ContainsItemWithName(t5) {
      return this._itemNameToValues.has(t5);
    }
    TryGetItemWithValue(t5, e2) {
      for (let [e3, n2] of this._itemNameToValues) if (n2 == t5) return { result: new b(this.name, e3), exists: true };
      return { result: b.Null, exists: false };
    }
    TryGetValueForItem(t5, e2) {
      if (!t5.itemName) return { result: 0, exists: false };
      let n2 = this._itemNameToValues.get(t5.itemName);
      return n2 ? { result: n2, exists: true } : { result: 0, exists: false };
    }
  };
  var Tt = class extends c {
    get typeName() {
      return "ListDefinition";
    }
    get runtimeListDefinition() {
      var t5;
      const e2 = /* @__PURE__ */ new Map();
      for (const t6 of this.itemDefinitions) e2.has(t6.name) ? this.Error(`List '${this.identifier}' contains duplicate items called '${t6.name}'`) : e2.set(t6.name, t6.seriesValue);
      return new Et((null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name) || "", e2);
    }
    constructor(t5) {
      super(), this.itemDefinitions = t5, this.identifier = null, this.variableAssignment = null, this._elementsByName = null, this.ItemNamed = (t6) => {
        if (null === this._elementsByName) {
          this._elementsByName = /* @__PURE__ */ new Map();
          for (const t7 of this.itemDefinitions) this._elementsByName.set(t7.name, t7);
        }
        return this._elementsByName.get(t6) || null;
      }, this.GenerateRuntimeObject = () => {
        var t6, e3;
        const n2 = new w();
        for (const e4 of this.itemDefinitions) if (e4.inInitialList) {
          const i2 = new b((null === (t6 = this.identifier) || void 0 === t6 ? void 0 : t6.name) || null, e4.name || null);
          n2.Add(i2, e4.seriesValue);
        }
        return n2.SetInitialOriginName((null === (e3 = this.identifier) || void 0 === e3 ? void 0 : e3.name) || ""), new W(n2);
      };
      let e2 = 1;
      for (const t6 of this.itemDefinitions) null !== t6.explicitValue && (e2 = t6.explicitValue), t6.seriesValue = e2, e2 += 1;
      this.AddContent(t5);
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5), t5.CheckForNamingCollisions(this, this.identifier, J.List);
    }
  };
  var At = class extends c {
    get variableName() {
      return this.variableIdentifier.name;
    }
    get typeName() {
      return this.isNewTemporaryDeclaration ? "temp" : this.isGlobalDeclaration ? null !== this.listDefinition ? "LIST" : "VAR" : "variable assignment";
    }
    get isDeclaration() {
      return this.isGlobalDeclaration || this.isNewTemporaryDeclaration;
    }
    constructor(t5) {
      let { assignedExpression: e2, isGlobalDeclaration: n2, isTemporaryNewDeclaration: i2, listDef: r2, variableIdentifier: s2 } = t5;
      super(), this._runtimeAssignment = null, this.expression = null, this.listDefinition = null, this.GenerateRuntimeObject = () => {
        let t6 = null;
        if (this.isGlobalDeclaration ? t6 = this.story : this.isNewTemporaryDeclaration && (t6 = ht(this)), t6 && t6.AddNewVariableDeclaration(this), this.isGlobalDeclaration) return null;
        const e3 = new k();
        return this.expression ? e3.AddContent(this.expression.runtimeObject) : this.listDefinition && e3.AddContent(this.listDefinition.runtimeObject), this._runtimeAssignment = new z(this.variableName, this.isNewTemporaryDeclaration), e3.AddContent(this._runtimeAssignment), e3;
      }, this.toString = () => `${this.isGlobalDeclaration ? "VAR" : this.isNewTemporaryDeclaration ? "~ temp" : ""} ${this.variableName}`, this.variableIdentifier = s2, this.isGlobalDeclaration = Boolean(n2), this.isNewTemporaryDeclaration = Boolean(i2), r2 instanceof Tt ? (this.listDefinition = this.AddContent(r2), this.listDefinition.variableAssignment = this, this.isGlobalDeclaration = true) : e2 && (this.expression = this.AddContent(e2));
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), this.isDeclaration && null === this.listDefinition && t5.CheckForNamingCollisions(this, this.variableIdentifier, this.isGlobalDeclaration ? J.Var : J.Temp), this.isGlobalDeclaration) {
        const t6 = r(this.expression, mt);
        !t6 || t6.isConstantReference || t6.isListItemReference || this.Error("global variable assignments cannot refer to other variables, only literal values, constants and list items");
      }
      if (!this.isNewTemporaryDeclaration) {
        const e2 = t5.ResolveVariableWithName(this.variableName, this);
        e2.found || (this.variableName in this.story.constants ? this.Error(`Can't re-assign to a constant (do you need to use VAR when declaring '${this.variableName}'?)`, this) : this.Error(`Variable could not be found to assign to: '${this.variableName}'`, this)), this._runtimeAssignment && (this._runtimeAssignment.isGlobal = e2.isGlobal);
      }
    }
  };
  var xt = class _xt extends c {
    get rootContainer() {
      return this._rootContainer || (this._rootContainer = this.GenerateRuntimeObject()), this._rootContainer;
    }
    get namedWeavePoints() {
      return this._namedWeavePoints;
    }
    get lastParsedSignificantObject() {
      if (0 === this.content.length) return null;
      let t5 = null;
      for (let e3 = this.content.length - 1; e3 >= 0; --e3) {
        t5 = this.content[e3];
        let n2 = r(t5, it);
        if ((!n2 || "\n" !== n2.text) && !this.IsGlobalDeclaration(t5)) break;
      }
      const e2 = r(t5, _xt);
      return e2 && (t5 = e2.lastParsedSignificantObject), t5;
    }
    constructor(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1;
      super(), this.previousWeavePoint = null, this.addContentToPreviousWeavePoint = false, this.hasSeenChoiceInSection = false, this.currentContainer = null, this._unnamedGatherCount = 0, this._choiceCount = 0, this._rootContainer = null, this._namedWeavePoints = /* @__PURE__ */ new Map(), this.looseEnds = [], this.gatherPointsToResolve = [], this.ResolveWeavePointNaming = () => {
        var t6, e3, n2;
        const i2 = [...this.FindAll(at)(((t7) => !(null === t7.name || void 0 === t7.name))), ...this.FindAll(X)(((t7) => !(null === t7.name || void 0 === t7.name)))];
        this._namedWeavePoints = /* @__PURE__ */ new Map();
        for (const r2 of i2) {
          const i3 = this.namedWeavePoints.get((null === (t6 = r2.identifier) || void 0 === t6 ? void 0 : t6.name) || "");
          if (i3) {
            const t7 = i3 instanceof at ? "gather" : "choice", e4 = i3;
            this.Error(`A ${t7} with the same label name '${r2.name}' already exists in this context on line ${e4.debugMetadata ? e4.debugMetadata.startLineNumber : "NO DEBUG METADATA AVAILABLE"}`, r2);
          }
          (null === (e3 = r2.identifier) || void 0 === e3 ? void 0 : e3.name) && this.namedWeavePoints.set(null === (n2 = r2.identifier) || void 0 === n2 ? void 0 : n2.name, r2);
        }
      }, this.ConstructWeaveHierarchyFromIndentation = () => {
        let t6 = 0;
        for (; t6 < this.content.length; ) {
          const e3 = this.content[t6];
          if (e3 instanceof X || e3 instanceof at) {
            const n2 = e3.indentationDepth - 1;
            if (n2 > this.baseIndentIndex) {
              let e4 = t6;
              for (; t6 < this.content.length; ) {
                const e5 = r(this.content[t6], X) || r(this.content[t6], at);
                if (null !== e5) {
                  if (e5.indentationDepth - 1 <= this.baseIndentIndex) break;
                }
                t6 += 1;
              }
              const i2 = t6 - e4, s2 = this.content.slice(e4, e4 + i2);
              this.content.splice(e4, i2);
              const a2 = new _xt(s2, n2);
              this.InsertContent(e4, a2), t6 = e4;
            }
          }
          t6 += 1;
        }
      }, this.DetermineBaseIndentationFromContent = (t6) => {
        for (const e3 of t6) if (e3 instanceof X || e3 instanceof at) return e3.indentationDepth - 1;
        return 0;
      }, this.GenerateRuntimeObject = () => {
        this._rootContainer = new k(), this.currentContainer = this._rootContainer, this.looseEnds = [], this.gatherPointsToResolve = [];
        for (const t6 of this.content) if (t6 instanceof X || t6 instanceof at) this.AddRuntimeForWeavePoint(t6);
        else if (t6 instanceof _xt) {
          const e3 = t6;
          this.AddRuntimeForNestedWeave(e3), this.gatherPointsToResolve.splice(0, 0, ...e3.gatherPointsToResolve);
        } else this.AddGeneralRuntimeContent(t6.runtimeObject);
        return this.PassLooseEndsToAncestors(), this._rootContainer;
      }, this.AddRuntimeForGather = (t6) => {
        const e3 = !this.hasSeenChoiceInSection;
        this.hasSeenChoiceInSection = false;
        const n2 = t6.runtimeContainer;
        if (t6.name || (n2.name = `g-${this._unnamedGatherCount}`, this._unnamedGatherCount += 1), e3) {
          if (!this.currentContainer) throw new Error();
          this.currentContainer.AddContent(n2);
        } else this.rootContainer.AddToNamedContentOnly(n2);
        for (const e4 of this.looseEnds) {
          const i2 = e4;
          if (i2 instanceof at) {
            if (i2.indentationDepth == t6.indentationDepth) continue;
          }
          let r2 = null;
          if (i2 instanceof vt) r2 = i2.runtimeObject;
          else {
            r2 = new H();
            const t7 = i2;
            if (!t7.runtimeContainer) throw new Error();
            t7.runtimeContainer.AddContent(r2);
          }
          this.gatherPointsToResolve.push(new St(r2, n2));
        }
        this.looseEnds = [], this.currentContainer = n2;
      }, this.AddRuntimeForWeavePoint = (t6) => {
        if (t6 instanceof at) this.AddRuntimeForGather(t6);
        else if (t6 instanceof X) {
          if (!this.currentContainer) throw new Error();
          this.previousWeavePoint instanceof at && this.looseEnds.splice(this.looseEnds.indexOf(this.previousWeavePoint), 1);
          const e3 = t6;
          if (this.currentContainer.AddContent(e3.runtimeObject), !e3.innerContentContainer) throw new Error();
          e3.innerContentContainer.name = `c-${this._choiceCount}`, this.currentContainer.AddToNamedContentOnly(e3.innerContentContainer), this._choiceCount += 1, this.hasSeenChoiceInSection = true;
        }
        if (this.addContentToPreviousWeavePoint = false, this.WeavePointHasLooseEnd(t6)) {
          this.looseEnds.push(t6);
          r(t6, X) && (this.addContentToPreviousWeavePoint = true);
        }
        this.previousWeavePoint = t6;
      }, this.AddRuntimeForNestedWeave = (t6) => {
        this.AddGeneralRuntimeContent(t6.rootContainer), null !== this.previousWeavePoint && (this.looseEnds.splice(this.looseEnds.indexOf(this.previousWeavePoint), 1), this.addContentToPreviousWeavePoint = false);
      }, this.AddGeneralRuntimeContent = (t6) => {
        if (null !== t6) if (this.addContentToPreviousWeavePoint) {
          if (!this.previousWeavePoint || !this.previousWeavePoint.runtimeContainer) throw new Error();
          this.previousWeavePoint.runtimeContainer.AddContent(t6);
        } else {
          if (!this.currentContainer) throw new Error();
          this.currentContainer.AddContent(t6);
        }
      }, this.PassLooseEndsToAncestors = () => {
        if (0 === this.looseEnds.length) return;
        let t6 = null, e3 = null, n2 = false;
        for (let i2 = this.parent; null !== i2; i2 = i2.parent) {
          const s2 = r(i2, _xt);
          s2 && (n2 || null !== t6 || (t6 = s2), n2 && null === e3 && (e3 = s2)), (i2 instanceof wt || i2 instanceof nt) && (n2 = true);
        }
        if (null !== t6 || null !== e3) for (let i2 = this.looseEnds.length - 1; i2 >= 0; i2 -= 1) {
          const r2 = this.looseEnds[i2];
          let s2 = false;
          if (n2) {
            if (r2 instanceof X && null !== t6) t6.ReceiveLooseEnd(r2), s2 = true;
            else if (!(r2 instanceof X)) {
              const n3 = t6 || e3;
              null !== n3 && (n3.ReceiveLooseEnd(r2), s2 = true);
            }
          } else (null == t6 ? void 0 : t6.hasOwnProperty("ReceiveLooseEnd")) && t6.ReceiveLooseEnd(r2), s2 = true;
          s2 && this.looseEnds.splice(i2, 1);
        }
      }, this.ReceiveLooseEnd = (t6) => {
        this.looseEnds.push(t6);
      }, this.WeavePointNamed = (t6) => {
        if (!this.namedWeavePoints) return null;
        let e3 = this.namedWeavePoints.get(t6);
        return e3 || null;
      }, this.IsGlobalDeclaration = (t6) => {
        const e3 = r(t6, At);
        if (e3 && e3.isGlobalDeclaration && e3.isDeclaration) return true;
        return !!r(t6, rt);
      }, this.ContentThatFollowsWeavePoint = (t6) => {
        const e3 = [], n2 = t6;
        if (null !== n2.content) for (const t7 of n2.content) this.IsGlobalDeclaration(t7) || e3.push(t7);
        const i2 = r(n2.parent, _xt);
        if (null === i2) throw new Error("Expected weave point parent to be weave?");
        for (let t7 = i2.content.indexOf(n2) + 1; t7 < i2.content.length; t7 += 1) {
          const n3 = i2.content[t7];
          if (!this.IsGlobalDeclaration(n3)) {
            if (n3 instanceof X || n3 instanceof at) break;
            if (n3 instanceof _xt) break;
            e3.push(n3);
          }
        }
        return e3;
      }, this.ValidateTermination = (t6) => {
        if (this.lastParsedSignificantObject instanceof d) return;
        if (null !== this.looseEnds && this.looseEnds.length > 0) for (const e3 of this.looseEnds) {
          const n2 = this.ContentThatFollowsWeavePoint(e3);
          this.ValidateFlowOfObjectsTerminates(n2, e3, t6);
        }
        else {
          for (const t7 of this.content) if (t7 instanceof X || t7 instanceof vt) return;
          this.ValidateFlowOfObjectsTerminates(this.content, this, t6);
        }
      }, this.BadNestedTerminationHandler = (t6) => {
        let e3 = null;
        for (let n3 = t6.parent; null !== n3; n3 = n3.parent) if (n3 instanceof wt || n3 instanceof nt) {
          e3 = r(n3, nt);
          break;
        }
        let n2 = "Choices nested in conditionals or sequences need to explicitly divert afterwards.";
        if (null !== e3) {
          1 === e3.FindAll(X)().length && (n2 = `Choices with conditions should be written: '* {condition} choice'. Otherwise, ${n2.toLowerCase()}`);
        }
        this.Error(n2, t6);
      }, this.ValidateFlowOfObjectsTerminates = (t6, e3, n2) => {
        let i2 = false, r2 = e3;
        for (const e4 of t6) {
          if (null !== e4.Find(vt)(((t7) => !(t7.isThread || t7.isTunnel || t7.isFunctionCall || t7.parent instanceof Ct))) && (i2 = true), null != e4.Find(_t)()) {
            i2 = true;
            break;
          }
          r2 = e4;
        }
        if (!i2) {
          if (r2 instanceof d) return;
          n2(r2);
        }
      }, this.WeavePointHasLooseEnd = (t6) => {
        if (null === t6.content) return true;
        for (let e3 = t6.content.length - 1; e3 >= 0; --e3) {
          let n2 = r(t6.content[e3], vt);
          if (n2) {
            if (!(n2.isThread || n2.isTunnel || n2.isFunctionCall)) return false;
          }
        }
        return true;
      }, this.CheckForWeavePointNamingCollisions = () => {
        if (!this.namedWeavePoints) return;
        const t6 = [];
        for (const e3 of this.ancestry) {
          const n2 = r(e3, ct);
          if (!n2) break;
          t6.push(n2);
        }
        for (const [e3, n2] of this.namedWeavePoints) for (const i2 of t6) {
          const t7 = i2.ContentWithNameAtLevel(e3);
          if (t7 && t7 !== n2) {
            const i3 = `${n2.GetType()} '${e3}' has the same label name as a ${t7.GetType()} (on ${t7.debugMetadata})`;
            this.Error(i3, n2);
          }
        }
      }, this.baseIndentIndex = -1 == e2 ? this.DetermineBaseIndentationFromContent(t5) : e2, this.AddContent(t5), this.ConstructWeaveHierarchyFromIndentation();
    }
    get typeName() {
      return "Weave";
    }
    ResolveReferences(t5) {
      if (super.ResolveReferences(t5), null !== this.looseEnds && this.looseEnds.length > 0) {
        let t6 = false;
        for (let e2 = this.parent; null !== e2; e2 = e2.parent) if (e2 instanceof wt || e2 instanceof nt) {
          t6 = true;
          break;
        }
        t6 && this.ValidateTermination(this.BadNestedTerminationHandler);
      }
      for (const t6 of this.gatherPointsToResolve) t6.divert.targetPath = t6.targetRuntimeObj.path;
      this.CheckForWeavePointNamingCollisions();
    }
  };
  var Pt = class extends c {
    get ownExpression() {
      return this._ownExpression;
    }
    set ownExpression(t5) {
      this._ownExpression = t5, this._ownExpression && this.AddContent(this._ownExpression);
    }
    constructor(t5) {
      super(), this._contentContainer = null, this._conditionalDivert = null, this._ownExpression = null, this._innerWeave = null, this.isTrueBranch = false, this.matchingEquality = false, this.isElse = false, this.isInline = false, this.returnDivert = null, this.GenerateRuntimeObject = () => {
        if (this._innerWeave) for (const t7 of this._innerWeave.content) {
          const e3 = r(t7, it);
          e3 && e3.text.startsWith("else:") && this.Warning("Saw the text 'else:' which is being treated as content. Did you mean '- else:'?", e3);
        }
        const t6 = new k(), e2 = this.matchingEquality && !this.isElse;
        if (e2 && t6.AddContent(D.Duplicate()), this._conditionalDivert = new H(), this._conditionalDivert.isConditional = !this.isElse, !this.isTrueBranch && !this.isElse) {
          const e3 = null !== this.ownExpression;
          e3 && t6.AddContent(D.EvalStart()), this.ownExpression && this.ownExpression.GenerateIntoContainer(t6), this.matchingEquality && t6.AddContent(j.CallWithName("==")), e3 && t6.AddContent(D.EvalEnd());
        }
        return t6.AddContent(this._conditionalDivert), this._contentContainer = this.GenerateRuntimeForContent(), this._contentContainer.name = "b", this.isInline || this._contentContainer.InsertContent(new O("\n"), 0), (e2 || this.isElse && this.matchingEquality) && this._contentContainer.InsertContent(D.PopEvaluatedValue(), 0), t6.AddToNamedContentOnly(this._contentContainer), this.returnDivert = new H(), this._contentContainer.AddContent(this.returnDivert), t6;
      }, this.GenerateRuntimeForContent = () => null === this._innerWeave ? new k() : this._innerWeave.rootContainer, t5 && (this._innerWeave = new xt(t5), this.AddContent(this._innerWeave));
    }
    get typeName() {
      return "ConditionalSingleBranch";
    }
    ResolveReferences(t5) {
      if (!this._conditionalDivert || !this._contentContainer) throw new Error();
      this._conditionalDivert.targetPath = this._contentContainer.path, super.ResolveReferences(t5);
    }
  };
  var Nt;
  !(function(t5) {
    t5[t5.ParsingString = 1] = "ParsingString", t5[t5.TagActive = 2] = "TagActive";
  })(Nt || (Nt = {}));
  var Ot = class _Ot {
    constructor() {
      this.startLineNumber = 0, this.endLineNumber = 0, this.startCharacterNumber = 0, this.endCharacterNumber = 0, this.fileName = null, this.sourceName = null;
    }
    Merge(t5) {
      let e2 = new _Ot();
      return e2.fileName = this.fileName, e2.sourceName = this.sourceName, this.startLineNumber < t5.startLineNumber ? (e2.startLineNumber = this.startLineNumber, e2.startCharacterNumber = this.startCharacterNumber) : this.startLineNumber > t5.startLineNumber ? (e2.startLineNumber = t5.startLineNumber, e2.startCharacterNumber = t5.startCharacterNumber) : (e2.startLineNumber = this.startLineNumber, e2.startCharacterNumber = Math.min(this.startCharacterNumber, t5.startCharacterNumber)), this.endLineNumber > t5.endLineNumber ? (e2.endLineNumber = this.endLineNumber, e2.endCharacterNumber = this.endCharacterNumber) : this.endLineNumber < t5.endLineNumber ? (e2.endLineNumber = t5.endLineNumber, e2.endCharacterNumber = t5.endCharacterNumber) : (e2.endLineNumber = this.endLineNumber, e2.endCharacterNumber = Math.max(this.endCharacterNumber, t5.endCharacterNumber)), e2;
    }
    toString() {
      return null !== this.fileName ? `line ${this.startLineNumber} of ${this.fileName}"` : "line " + this.startLineNumber;
    }
  };
  var It = class extends c {
    get name() {
      var t5;
      return (null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name) || null;
    }
    constructor(t5, e2) {
      super(), this.identifier = t5, this.argumentNames = e2, this.GenerateRuntimeObject = () => (this.story.AddExternal(this), null);
    }
    get typeName() {
      return "EXTERNAL";
    }
    toString() {
      var t5;
      return `EXTERNAL ${null === (t5 = this.identifier) || void 0 === t5 ? void 0 : t5.name}`;
    }
  };
  var Ft = class {
    constructor(t5, e2, n2) {
      this.name = t5, this.args = e2, this.isFunction = n2;
    }
  };
  var Wt = class extends c {
    constructor(t5) {
      super(), this._objToWrap = t5, this.GenerateRuntimeObject = () => this._objToWrap;
    }
  };
  var Rt = class extends Wt {
    constructor(t5) {
      super(t5);
    }
    get typeName() {
      return "Glue";
    }
  };
  var kt = class extends S {
    toString() {
      return "Glue";
    }
  };
  var Dt = class extends L {
    constructor(t5, e2, n2) {
      super(), this.varIdentifier = t5, this._runtimeAssignment = null, this.expression = null, this.GenerateIntoContainer = (t6) => {
        var e3, n3;
        t6.AddContent(new pt((null === (e3 = this.varIdentifier) || void 0 === e3 ? void 0 : e3.name) || null)), this.expression ? this.expression.GenerateIntoContainer(t6) : t6.AddContent(new P(1)), t6.AddContent(j.CallWithName(this.isInc ? "+" : "-")), this._runtimeAssignment = new z((null === (n3 = this.varIdentifier) || void 0 === n3 ? void 0 : n3.name) || null, false), t6.AddContent(this._runtimeAssignment);
      }, this.toString = () => {
        var t6, e3;
        return this.expression ? `${null === (t6 = this.varIdentifier) || void 0 === t6 ? void 0 : t6.name}${this.isInc ? " += " : " -= "}${this.expression}` : `${null === (e3 = this.varIdentifier) || void 0 === e3 ? void 0 : e3.name}` + (this.isInc ? "++" : "--");
      }, e2 instanceof L ? (this.expression = e2, this.AddContent(this.expression), this.isInc = Boolean(n2)) : this.isInc = e2;
    }
    get typeName() {
      return "IncDecExpression";
    }
    ResolveReferences(t5) {
      var e2;
      super.ResolveReferences(t5);
      const n2 = t5.ResolveVariableWithName((null === (e2 = this.varIdentifier) || void 0 === e2 ? void 0 : e2.name) || "", this);
      if (n2.found || this.Error(`variable for ${this.incrementDecrementWord} could not be found: '${this.varIdentifier}' after searching: {this.descriptionOfScope}`), !this._runtimeAssignment) throw new Error();
      this._runtimeAssignment.isGlobal = n2.isGlobal, this.parent instanceof xt || this.parent instanceof ct || this.parent instanceof dt || this.Error(`Can't use ${this.incrementDecrementWord} as sub-expression`);
    }
    get incrementDecrementWord() {
      return this.isInc ? "increment" : "decrement";
    }
  };
  var Lt = class extends c {
    constructor(t5) {
      super(), this.includedStory = t5, this.GenerateRuntimeObject = () => null;
    }
    get typeName() {
      return "IncludedFile";
    }
  };
  var Vt = class {
    constructor(t5, e2, n2) {
      this.type = t5, this.precedence = e2, this.requireWhitespace = n2, this.toString = () => this.type;
    }
  };
  var jt = class extends ct {
    get flowLevel() {
      return st.Knot;
    }
    constructor(t5, e2, n2, i2) {
      super(t5, e2, n2, i2);
    }
    get typeName() {
      return this.isFunction ? "Function" : "Knot";
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5);
      let e2 = this.story;
      for (const t6 in this.subFlowsByName) {
        const n2 = e2.ContentWithNameAtLevel(t6, st.Knot, false);
        if (n2) {
          const e3 = this.subFlowsByName.get(t6), i2 = `Stitch '${e3 ? e3.name : "NO STITCH FOUND"}' has the same name as a knot (on ${n2.debugMetadata})`;
          this.Error(i2, e3);
        }
      }
    }
  };
  var Bt = class extends L {
    constructor(t5) {
      super(), this.itemIdentifierList = t5, this.GenerateIntoContainer = (t6) => {
        var e2, n2;
        const i2 = new w();
        if (null != this.itemIdentifierList) for (const t7 of this.itemIdentifierList) {
          const r2 = (null === (e2 = null == t7 ? void 0 : t7.name) || void 0 === e2 ? void 0 : e2.split(".")) || [];
          let s2 = null, a2 = "";
          r2.length > 1 ? (s2 = r2[0], a2 = r2[1]) : a2 = r2[0];
          const o2 = this.story.ResolveListItem(s2, a2, this);
          if (null === o2) null === s2 ? this.Error(`Could not find list definition that contains item '${t7}'`) : this.Error(`Could not find list item ${t7}`);
          else {
            if (null == o2.parent) return void this.Error(`Could not find list definition for item ${t7}`);
            s2 || (s2 = (null === (n2 = o2.parent.identifier) || void 0 === n2 ? void 0 : n2.name) || null);
            const e3 = new b(s2, o2.name || null);
            i2.has(e3.serialized()) ? this.Warning(`Duplicate of item '${t7}' in list.`) : i2.Add(e3, o2.seriesValue);
          }
        }
        t6.AddContent(new W(i2));
      };
    }
    get typeName() {
      return "List";
    }
  };
  var Mt = class extends c {
    get fullName() {
      var t5;
      const e2 = this.parent;
      if (null === e2) throw new Error("Can't get full name without a parent list.");
      return `${null === (t5 = e2.identifier) || void 0 === t5 ? void 0 : t5.name}.${this.name}`;
    }
    get typeName() {
      return "ListElement";
    }
    get name() {
      var t5;
      return (null === (t5 = this.indentifier) || void 0 === t5 ? void 0 : t5.name) || null;
    }
    constructor(t5, e2) {
      let n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null;
      super(), this.indentifier = t5, this.inInitialList = e2, this.explicitValue = n2, this.seriesValue = 0, this.parent = null, this.GenerateRuntimeObject = () => {
        throw new Error("Not implemented.");
      }, this.toString = () => this.fullName, this.parent = this.parent;
    }
    ResolveReferences(t5) {
      super.ResolveReferences(t5), t5.CheckForNamingCollisions(this, this.indentifier, J.ListItem);
    }
  };
  var Gt;
  !(function(t5) {
    t5[t5.InnerBlock = 0] = "InnerBlock", t5[t5.Stitch = 1] = "Stitch", t5[t5.Knot = 2] = "Knot", t5[t5.Top = 3] = "Top";
  })(Gt || (Gt = {}));
  var $t = class extends ct {
    get flowLevel() {
      return st.Stitch;
    }
    constructor(t5, e2, n2, i2) {
      super(t5, e2, n2, i2), this.baseToString = this.toString, this.toString = () => `${null !== this.parent ? this.parent + " > " : ""}${this.baseToString()}`;
    }
    get typeName() {
      return "Stitch";
    }
  };
  var qt = class extends S {
    constructor(t5) {
      super(), this.text = t5.toString() || "";
    }
    toString() {
      return "# " + this.text;
    }
  };
  var Ut = class _Ut extends S {
    constructor() {
      super(...arguments), this.text = "", this.index = 0, this.threadAtGeneration = null, this.sourcePath = "", this.targetPath = null, this.isInvisibleDefault = false, this.tags = null, this.originalThreadIndex = 0;
    }
    get pathStringOnChoice() {
      return null === this.targetPath ? v("Choice.targetPath") : this.targetPath.toString();
    }
    set pathStringOnChoice(t5) {
      this.targetPath = new p(t5);
    }
    Clone() {
      let t5 = new _Ut();
      return t5.text = this.text, t5.sourcePath = this.sourcePath, t5.index = this.index, t5.targetPath = this.targetPath, t5.originalThreadIndex = this.originalThreadIndex, t5.isInvisibleDefault = this.isInvisibleDefault, null !== this.threadAtGeneration && (t5.threadAtGeneration = this.threadAtGeneration.Copy()), t5;
    }
  };
  var Kt = class {
    constructor(t5) {
      this._lists = /* @__PURE__ */ new Map(), this._allUnambiguousListValueCache = /* @__PURE__ */ new Map();
      for (let e2 of t5) {
        this._lists.set(e2.name, e2);
        for (let [t6, n2] of e2.items) {
          let e3 = b.fromSerializedKey(t6), i2 = new W(e3, n2);
          if (!e3.itemName) throw new Error("item.itemName is null or undefined.");
          this._allUnambiguousListValueCache.set(e3.itemName, i2), this._allUnambiguousListValueCache.set(e3.fullName, i2);
        }
      }
    }
    get lists() {
      let t5 = [];
      for (let [, e2] of this._lists) t5.push(e2);
      return t5;
    }
    TryListGetDefinition(t5, e2) {
      if (null === t5) return { result: e2, exists: false };
      let n2 = this._lists.get(t5);
      return n2 ? { result: n2, exists: true } : { result: e2, exists: false };
    }
    FindSingleItemListWithName(t5) {
      if (null === t5) return v("name");
      let e2 = this._allUnambiguousListValueCache.get(t5);
      return void 0 !== e2 ? e2 : null;
    }
  };
  var Ht = class _Ht {
    static JArrayToRuntimeObjList(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] && arguments[1], n2 = t5.length;
      e2 && n2--;
      let i2 = [];
      for (let e3 = 0; e3 < n2; e3++) {
        let n3 = t5[e3], r2 = this.JTokenToRuntimeObject(n3);
        if (null === r2) return v("runtimeObj");
        i2.push(r2);
      }
      return i2;
    }
    static WriteDictionaryRuntimeObjs(t5, e2) {
      t5.WriteObjectStart();
      for (let [n2, i2] of e2) t5.WritePropertyStart(n2), this.WriteRuntimeObject(t5, i2), t5.WritePropertyEnd();
      t5.WriteObjectEnd();
    }
    static WriteListRuntimeObjs(t5, e2) {
      t5.WriteArrayStart();
      for (let n2 of e2) this.WriteRuntimeObject(t5, n2);
      t5.WriteArrayEnd();
    }
    static WriteIntDictionary(t5, e2) {
      t5.WriteObjectStart();
      for (let [n2, i2] of e2) t5.WriteIntProperty(n2, i2);
      t5.WriteObjectEnd();
    }
    static WriteRuntimeObject(t5, e2) {
      let n2 = r(e2, k);
      if (n2) return void this.WriteRuntimeContainer(t5, n2);
      let i2 = r(e2, H);
      if (i2) {
        let e3, n3 = "->";
        return i2.isExternal ? n3 = "x()" : i2.pushesToStack && (i2.stackPushType == g.Function ? n3 = "f()" : i2.stackPushType == g.Tunnel && (n3 = "->t->")), e3 = i2.hasVariableTarget ? i2.variableDivertName : i2.targetPathString, t5.WriteObjectStart(), t5.WriteProperty(n3, e3), i2.hasVariableTarget && t5.WriteProperty("var", true), i2.isConditional && t5.WriteProperty("c", true), i2.externalArgs > 0 && t5.WriteIntProperty("exArgs", i2.externalArgs), void t5.WriteObjectEnd();
      }
      let s2 = r(e2, U);
      if (s2) return t5.WriteObjectStart(), t5.WriteProperty("*", s2.pathStringOnChoice), t5.WriteIntProperty("flg", s2.flags), void t5.WriteObjectEnd();
      let a2 = r(e2, x);
      if (a2) return void t5.WriteBool(a2.value);
      let o2 = r(e2, P);
      if (o2) return void t5.WriteInt(o2.value);
      let l2 = r(e2, N);
      if (l2) return void t5.WriteFloat(l2.value);
      let h2 = r(e2, O);
      if (h2) return void (h2.isNewline ? t5.Write("\n", false) : (t5.WriteStringStart(), t5.WriteStringInner("^"), t5.WriteStringInner(h2.value), t5.WriteStringEnd()));
      let u2 = r(e2, W);
      if (u2) return void this.WriteInkList(t5, u2);
      let c2 = r(e2, I);
      if (c2) return t5.WriteObjectStart(), null === c2.value ? v("divTargetVal.value") : (t5.WriteProperty("^->", c2.value.componentsString), void t5.WriteObjectEnd());
      let d2 = r(e2, F);
      if (d2) return t5.WriteObjectStart(), t5.WriteProperty("^var", d2.value), t5.WriteIntProperty("ci", d2.contextIndex), void t5.WriteObjectEnd();
      if (r(e2, kt)) return void t5.Write("<>");
      let p2 = r(e2, D);
      if (p2) return void t5.Write(_Ht._controlCommandNames[p2.commandType]);
      let m2 = r(e2, j);
      if (m2) {
        let e3 = m2.name;
        return "^" == e3 && (e3 = "L^"), void t5.Write(e3);
      }
      let f2 = r(e2, pt);
      if (f2) {
        t5.WriteObjectStart();
        let e3 = f2.pathStringForCount;
        return null != e3 ? t5.WriteProperty("CNT?", e3) : t5.WriteProperty("VAR?", f2.name), void t5.WriteObjectEnd();
      }
      let C2 = r(e2, z);
      if (C2) {
        t5.WriteObjectStart();
        let e3 = C2.isGlobal ? "VAR=" : "temp=";
        return t5.WriteProperty(e3, C2.variableName), C2.isNewDeclaration || t5.WriteProperty("re", true), void t5.WriteObjectEnd();
      }
      if (r(e2, V)) return void t5.Write("void");
      let S2 = r(e2, qt);
      if (S2) return t5.WriteObjectStart(), t5.WriteProperty("#", S2.text), void t5.WriteObjectEnd();
      let y2 = r(e2, Ut);
      if (!y2) throw new Error("Failed to convert runtime object to Json token: " + e2);
      this.WriteChoice(t5, y2);
    }
    static JObjectToDictionaryRuntimeObjs(t5) {
      let e2 = /* @__PURE__ */ new Map();
      for (let n2 in t5) if (t5.hasOwnProperty(n2)) {
        let i2 = this.JTokenToRuntimeObject(t5[n2]);
        if (null === i2) return v("inkObject");
        e2.set(n2, i2);
      }
      return e2;
    }
    static JObjectToIntDictionary(t5) {
      let e2 = /* @__PURE__ */ new Map();
      for (let n2 in t5) t5.hasOwnProperty(n2) && e2.set(n2, parseInt(t5[n2]));
      return e2;
    }
    static JTokenToRuntimeObject(t5) {
      if ("number" == typeof t5 && !isNaN(t5) || "boolean" == typeof t5) return A.Create(t5);
      if ("string" == typeof t5) {
        let e2 = t5.toString();
        const n2 = /^([0-9]+.[0-9]+f)$/.exec(e2);
        if (n2) return new N(parseFloat(n2[0]));
        let i2 = e2[0];
        if ("^" == i2) return new O(e2.substring(1));
        if ("\n" == i2 && 1 == e2.length) return new O("\n");
        if ("<>" == e2) return new kt();
        for (let t6 = 0; t6 < _Ht._controlCommandNames.length; ++t6) {
          if (e2 == _Ht._controlCommandNames[t6]) return new D(t6);
        }
        if ("L^" == e2 && (e2 = "^"), j.CallExistsWithName(e2)) return j.CallWithName(e2);
        if ("->->" == e2) return D.PopTunnel();
        if ("~ret" == e2) return D.PopFunction();
        if ("void" == e2) return new V();
      }
      if ("object" == typeof t5 && !Array.isArray(t5)) {
        let e2, n2 = t5;
        if (n2["^->"]) return e2 = n2["^->"], new I(new p(e2.toString()));
        if (n2["^var"]) {
          e2 = n2["^var"];
          let t6 = new F(e2.toString());
          return "ci" in n2 && (e2 = n2.ci, t6.contextIndex = parseInt(e2)), t6;
        }
        let i2 = false, r2 = false, s2 = g.Function, a2 = false;
        if ((e2 = n2["->"]) ? i2 = true : (e2 = n2["f()"]) ? (i2 = true, r2 = true, s2 = g.Function) : (e2 = n2["->t->"]) ? (i2 = true, r2 = true, s2 = g.Tunnel) : (e2 = n2["x()"]) && (i2 = true, a2 = true, r2 = false, s2 = g.Function), i2) {
          let t6 = new H();
          t6.pushesToStack = r2, t6.stackPushType = s2, t6.isExternal = a2;
          let i3 = e2.toString();
          return (e2 = n2.var) ? t6.variableDivertName = i3 : t6.targetPathString = i3, t6.isConditional = !!n2.c, a2 && (e2 = n2.exArgs) && (t6.externalArgs = parseInt(e2)), t6;
        }
        if (e2 = n2["*"]) {
          let t6 = new U();
          return t6.pathStringOnChoice = e2.toString(), (e2 = n2.flg) && (t6.flags = parseInt(e2)), t6;
        }
        if (e2 = n2["VAR?"]) return new pt(e2.toString());
        if (e2 = n2["CNT?"]) {
          let t6 = new pt();
          return t6.pathStringForCount = e2.toString(), t6;
        }
        let o2 = false, l2 = false;
        if ((e2 = n2["VAR="]) ? (o2 = true, l2 = true) : (e2 = n2["temp="]) && (o2 = true, l2 = false), o2) {
          let t6 = e2.toString(), i3 = !n2.re, r3 = new z(t6, i3);
          return r3.isGlobal = l2, r3;
        }
        if (void 0 !== n2["#"]) return e2 = n2["#"], new qt(e2.toString());
        if (e2 = n2.list) {
          let t6 = e2, i3 = new w();
          if (e2 = n2.origins) {
            let t7 = e2;
            i3.SetInitialOriginNames(t7);
          }
          for (let e3 in t6) if (t6.hasOwnProperty(e3)) {
            let n3 = t6[e3], r3 = new b(e3), s3 = parseInt(n3);
            i3.Add(r3, s3);
          }
          return new W(i3);
        }
        if (null != n2.originalChoicePath) return this.JObjectToChoice(n2);
      }
      if (Array.isArray(t5)) return this.JArrayToContainer(t5);
      if (null == t5) return null;
      throw new Error("Failed to convert token to runtime object: " + this.toJson(t5, ["parent"]));
    }
    static toJson(t5, e2, n2) {
      return JSON.stringify(t5, ((t6, n3) => (null == e2 ? void 0 : e2.some(((e3) => e3 === t6))) ? void 0 : n3), n2);
    }
    static WriteRuntimeContainer(t5, e2) {
      let n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      if (t5.WriteArrayStart(), null === e2) return v("container");
      for (let n3 of e2.content) this.WriteRuntimeObject(t5, n3);
      let i2 = e2.namedOnlyContent, s2 = e2.countFlags, a2 = null != e2.name && !n2, o2 = null != i2 || s2 > 0 || a2;
      if (o2 && t5.WriteObjectStart(), null != i2) for (let [e3, n3] of i2) {
        let i3 = e3, s3 = r(n3, k);
        t5.WritePropertyStart(i3), this.WriteRuntimeContainer(t5, s3, true), t5.WritePropertyEnd();
      }
      s2 > 0 && t5.WriteIntProperty("#f", s2), a2 && t5.WriteProperty("#n", e2.name), o2 ? t5.WriteObjectEnd() : t5.WriteNull(), t5.WriteArrayEnd();
    }
    static JArrayToContainer(t5) {
      let e2 = new k();
      e2.content = this.JArrayToRuntimeObjList(t5, true);
      let n2 = t5[t5.length - 1];
      if (null != n2) {
        let t6 = /* @__PURE__ */ new Map();
        for (let i2 in n2) if ("#f" == i2) e2.countFlags = parseInt(n2[i2]);
        else if ("#n" == i2) e2.name = n2[i2].toString();
        else {
          let e3 = this.JTokenToRuntimeObject(n2[i2]), s2 = r(e3, k);
          s2 && (s2.name = i2), t6.set(i2, e3);
        }
        e2.namedOnlyContent = t6;
      }
      return e2;
    }
    static JObjectToChoice(t5) {
      let e2 = new Ut();
      return e2.text = t5.text.toString(), e2.index = parseInt(t5.index), e2.sourcePath = t5.originalChoicePath.toString(), e2.originalThreadIndex = parseInt(t5.originalThreadIndex), e2.pathStringOnChoice = t5.targetPath.toString(), e2.tags = this.JArrayToTags(t5), e2;
    }
    static JArrayToTags(t5) {
      return t5.tags ? t5.tags : null;
    }
    static WriteChoice(t5, e2) {
      t5.WriteObjectStart(), t5.WriteProperty("text", e2.text), t5.WriteIntProperty("index", e2.index), t5.WriteProperty("originalChoicePath", e2.sourcePath), t5.WriteIntProperty("originalThreadIndex", e2.originalThreadIndex), t5.WriteProperty("targetPath", e2.pathStringOnChoice), this.WriteChoiceTags(t5, e2), t5.WriteObjectEnd();
    }
    static WriteChoiceTags(t5, e2) {
      if (e2.tags && e2.tags.length > 0) {
        t5.WritePropertyStart("tags"), t5.WriteArrayStart();
        for (const n2 of e2.tags) t5.Write(n2);
        t5.WriteArrayEnd(), t5.WritePropertyEnd();
      }
    }
    static WriteInkList(t5, e2) {
      let n2 = e2.value;
      if (null === n2) return v("rawList");
      t5.WriteObjectStart(), t5.WritePropertyStart("list"), t5.WriteObjectStart();
      for (let [e3, i2] of n2) {
        let n3 = b.fromSerializedKey(e3), r2 = i2;
        if (null === n3.itemName) return v("item.itemName");
        t5.WritePropertyNameStart(), t5.WritePropertyNameInner(n3.originName ? n3.originName : "?"), t5.WritePropertyNameInner("."), t5.WritePropertyNameInner(n3.itemName), t5.WritePropertyNameEnd(), t5.Write(r2), t5.WritePropertyEnd();
      }
      if (t5.WriteObjectEnd(), t5.WritePropertyEnd(), 0 == n2.Count && null != n2.originNames && n2.originNames.length > 0) {
        t5.WritePropertyStart("origins"), t5.WriteArrayStart();
        for (let e3 of n2.originNames) t5.Write(e3);
        t5.WriteArrayEnd(), t5.WritePropertyEnd();
      }
      t5.WriteObjectEnd();
    }
    static ListDefinitionsToJToken(t5) {
      let e2 = {};
      for (let n2 of t5.lists) {
        let t6 = {};
        for (let [e3, i2] of n2.items) {
          let n3 = b.fromSerializedKey(e3);
          if (null === n3.itemName) return v("item.itemName");
          t6[n3.itemName] = i2;
        }
        e2[n2.name] = t6;
      }
      return e2;
    }
    static JTokenToListDefinitions(t5) {
      let e2 = t5, n2 = [];
      for (let t6 in e2) if (e2.hasOwnProperty(t6)) {
        let i2 = t6.toString(), r2 = e2[t6], s2 = /* @__PURE__ */ new Map();
        for (let n3 in r2) if (e2.hasOwnProperty(t6)) {
          let t7 = r2[n3];
          s2.set(n3, parseInt(t7));
        }
        let a2 = new Et(i2, s2);
        n2.push(a2);
      }
      return new Kt(n2);
    }
  };
  Ht._controlCommandNames = (() => {
    let t5 = [];
    t5[D.CommandType.EvalStart] = "ev", t5[D.CommandType.EvalOutput] = "out", t5[D.CommandType.EvalEnd] = "/ev", t5[D.CommandType.Duplicate] = "du", t5[D.CommandType.PopEvaluatedValue] = "pop", t5[D.CommandType.PopFunction] = "~ret", t5[D.CommandType.PopTunnel] = "->->", t5[D.CommandType.BeginString] = "str", t5[D.CommandType.EndString] = "/str", t5[D.CommandType.NoOp] = "nop", t5[D.CommandType.ChoiceCount] = "choiceCnt", t5[D.CommandType.Turns] = "turn", t5[D.CommandType.TurnsSince] = "turns", t5[D.CommandType.ReadCount] = "readc", t5[D.CommandType.Random] = "rnd", t5[D.CommandType.SeedRandom] = "srnd", t5[D.CommandType.VisitIndex] = "visit", t5[D.CommandType.SequenceShuffleIndex] = "seq", t5[D.CommandType.StartThread] = "thread", t5[D.CommandType.Done] = "done", t5[D.CommandType.End] = "end", t5[D.CommandType.ListFromInt] = "listInt", t5[D.CommandType.ListRange] = "range", t5[D.CommandType.ListRandom] = "lrnd", t5[D.CommandType.BeginTag] = "#", t5[D.CommandType.EndTag] = "/#";
    for (let e2 = 0; e2 < D.CommandType.TOTAL_VALUES; ++e2) if (null == t5[e2]) throw new Error("Control command not accounted for in serialisation");
    return t5;
  })();
  var Jt = class _Jt {
    get elements() {
      return this.callStack;
    }
    get depth() {
      return this.elements.length;
    }
    get currentElement() {
      let t5 = this._threads[this._threads.length - 1].callstack;
      return t5[t5.length - 1];
    }
    get currentElementIndex() {
      return this.callStack.length - 1;
    }
    get currentThread() {
      return this._threads[this._threads.length - 1];
    }
    set currentThread(t5) {
      m.Assert(1 == this._threads.length, "Shouldn't be directly setting the current thread when we have a stack of them"), this._threads.length = 0, this._threads.push(t5);
    }
    get canPop() {
      return this.callStack.length > 1;
    }
    constructor() {
      if (this._threadCounter = 0, this._startOfRoot = K.Null, arguments[0] instanceof ie) {
        let t5 = arguments[0];
        this._startOfRoot = K.StartOf(t5.rootContentContainer), this.Reset();
      } else {
        let t5 = arguments[0];
        this._threads = [];
        for (let e2 of t5._threads) this._threads.push(e2.Copy());
        this._threadCounter = t5._threadCounter, this._startOfRoot = t5._startOfRoot.copy();
      }
    }
    Reset() {
      this._threads = [], this._threads.push(new _Jt.Thread()), this._threads[0].callstack.push(new _Jt.Element(g.Tunnel, this._startOfRoot));
    }
    SetJsonToken(t5, e2) {
      this._threads.length = 0;
      let n2 = t5.threads;
      for (let t6 of n2) {
        let n3 = t6, i2 = new _Jt.Thread(n3, e2);
        this._threads.push(i2);
      }
      this._threadCounter = parseInt(t5.threadCounter), this._startOfRoot = K.StartOf(e2.rootContentContainer);
    }
    WriteJson(t5) {
      t5.WriteObject(((t6) => {
        t6.WritePropertyStart("threads"), t6.WriteArrayStart();
        for (let e2 of this._threads) e2.WriteJson(t6);
        t6.WriteArrayEnd(), t6.WritePropertyEnd(), t6.WritePropertyStart("threadCounter"), t6.WriteInt(this._threadCounter), t6.WritePropertyEnd();
      }));
    }
    PushThread() {
      let t5 = this.currentThread.Copy();
      this._threadCounter++, t5.threadIndex = this._threadCounter, this._threads.push(t5);
    }
    ForkThread() {
      let t5 = this.currentThread.Copy();
      return this._threadCounter++, t5.threadIndex = this._threadCounter, t5;
    }
    PopThread() {
      if (!this.canPopThread) throw new Error("Can't pop thread");
      this._threads.splice(this._threads.indexOf(this.currentThread), 1);
    }
    get canPopThread() {
      return this._threads.length > 1 && !this.elementIsEvaluateFromGame;
    }
    get elementIsEvaluateFromGame() {
      return this.currentElement.type == g.FunctionEvaluationFromGame;
    }
    Push(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : 0, n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : 0, i2 = new _Jt.Element(t5, this.currentElement.currentPointer, false);
      i2.evaluationStackHeightWhenPushed = e2, i2.functionStartInOutputStream = n2, this.callStack.push(i2);
    }
    CanPop() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      return !!this.canPop && (null == t5 || this.currentElement.type == t5);
    }
    Pop() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      if (!this.CanPop(t5)) throw new Error("Mismatched push/pop in Callstack");
      this.callStack.pop();
    }
    GetTemporaryVariableWithName(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1;
      -1 == e2 && (e2 = this.currentElementIndex + 1);
      let n2 = E(this.callStack[e2 - 1].temporaryVariables, t5, null);
      return n2.exists ? n2.result : null;
    }
    SetTemporaryVariable(t5, e2, n2) {
      let i2 = arguments.length > 3 && void 0 !== arguments[3] ? arguments[3] : -1;
      -1 == i2 && (i2 = this.currentElementIndex + 1);
      let r2 = this.callStack[i2 - 1];
      if (!n2 && !r2.temporaryVariables.get(t5)) throw new Error("Could not find temporary variable to set: " + t5);
      let s2 = E(r2.temporaryVariables, t5, null);
      s2.exists && W.RetainListOriginsForAssignment(s2.result, e2), r2.temporaryVariables.set(t5, e2);
    }
    ContextForVariableNamed(t5) {
      return this.currentElement.temporaryVariables.get(t5) ? this.currentElementIndex + 1 : 0;
    }
    ThreadWithIndex(t5) {
      let e2 = this._threads.filter(((e3) => {
        if (e3.threadIndex == t5) return e3;
      }));
      return e2.length > 0 ? e2[0] : null;
    }
    get callStack() {
      return this.currentThread.callstack;
    }
    get callStackTrace() {
      let t5 = new y();
      for (let e2 = 0; e2 < this._threads.length; e2++) {
        let n2 = this._threads[e2], i2 = e2 == this._threads.length - 1;
        t5.AppendFormat("=== THREAD {0}/{1} {2}===\n", e2 + 1, this._threads.length, i2 ? "(current) " : "");
        for (let e3 = 0; e3 < n2.callstack.length; e3++) {
          n2.callstack[e3].type == g.Function ? t5.Append("  [FUNCTION] ") : t5.Append("  [TUNNEL] ");
          let i3 = n2.callstack[e3].currentPointer;
          if (!i3.isNull) {
            if (t5.Append("<SOMEWHERE IN "), null === i3.container) return v("pointer.container");
            t5.Append(i3.container.path.toString()), t5.AppendLine(">");
          }
        }
      }
      return t5.toString();
    }
  };
  !(function(t5) {
    class e2 {
      constructor(t6, e3) {
        let n3 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
        this.evaluationStackHeightWhenPushed = 0, this.functionStartInOutputStream = 0, this.currentPointer = e3.copy(), this.inExpressionEvaluation = n3, this.temporaryVariables = /* @__PURE__ */ new Map(), this.type = t6;
      }
      Copy() {
        let t6 = new e2(this.type, this.currentPointer, this.inExpressionEvaluation);
        return t6.temporaryVariables = new Map(this.temporaryVariables), t6.evaluationStackHeightWhenPushed = this.evaluationStackHeightWhenPushed, t6.functionStartInOutputStream = this.functionStartInOutputStream, t6;
      }
    }
    t5.Element = e2;
    class n2 {
      constructor() {
        if (this.threadIndex = 0, this.previousPointer = K.Null, this.callstack = [], arguments[0] && arguments[1]) {
          let t6 = arguments[0], n3 = arguments[1];
          this.threadIndex = parseInt(t6.threadIndex);
          let i2 = t6.callstack;
          for (let t7 of i2) {
            let i3, r3 = t7, s2 = parseInt(r3.type), a2 = K.Null, o2 = r3.cPath;
            if (void 0 !== o2) {
              i3 = o2.toString();
              let t8 = n3.ContentAtPath(new p(i3));
              if (a2.container = t8.container, a2.index = parseInt(r3.idx), null == t8.obj) throw new Error("When loading state, internal story location couldn't be found: " + i3 + ". Has the story changed since this save data was created?");
              t8.approximate && (null !== a2.container ? n3.Warning("When loading state, exact internal story location couldn't be found: '" + i3 + "', so it was approximated to '" + a2.container.path.toString() + "' to recover. Has the story changed since this save data was created?") : n3.Warning("When loading state, exact internal story location couldn't be found: '" + i3 + "' and it may not be recoverable. Has the story changed since this save data was created?"));
            }
            let l2 = !!r3.exp, h2 = new e2(s2, a2, l2), u2 = r3.temp;
            void 0 !== u2 ? h2.temporaryVariables = Ht.JObjectToDictionaryRuntimeObjs(u2) : h2.temporaryVariables.clear(), this.callstack.push(h2);
          }
          let r2 = t6.previousContentObject;
          if (void 0 !== r2) {
            let t7 = new p(r2.toString());
            this.previousPointer = n3.PointerAtPath(t7);
          }
        }
      }
      Copy() {
        let t6 = new n2();
        t6.threadIndex = this.threadIndex;
        for (let e3 of this.callstack) t6.callstack.push(e3.Copy());
        return t6.previousPointer = this.previousPointer.copy(), t6;
      }
      WriteJson(t6) {
        t6.WriteObjectStart(), t6.WritePropertyStart("callstack"), t6.WriteArrayStart();
        for (let e3 of this.callstack) {
          if (t6.WriteObjectStart(), !e3.currentPointer.isNull) {
            if (null === e3.currentPointer.container) return v("el.currentPointer.container");
            t6.WriteProperty("cPath", e3.currentPointer.container.path.componentsString), t6.WriteIntProperty("idx", e3.currentPointer.index);
          }
          t6.WriteProperty("exp", e3.inExpressionEvaluation), t6.WriteIntProperty("type", e3.type), e3.temporaryVariables.size > 0 && (t6.WritePropertyStart("temp"), Ht.WriteDictionaryRuntimeObjs(t6, e3.temporaryVariables), t6.WritePropertyEnd()), t6.WriteObjectEnd();
        }
        if (t6.WriteArrayEnd(), t6.WritePropertyEnd(), t6.WriteIntProperty("threadIndex", this.threadIndex), !this.previousPointer.isNull) {
          let e3 = this.previousPointer.Resolve();
          if (null === e3) return v("this.previousPointer.Resolve()");
          t6.WriteProperty("previousContentObject", e3.path.toString());
        }
        t6.WriteObjectEnd();
      }
    }
    t5.Thread = n2;
  })(Jt || (Jt = {}));
  var zt = class _zt extends class {
  } {
    variableChangedEvent(t5, e2) {
      for (let n2 of this.variableChangedEventCallbacks) n2(t5, e2);
    }
    StartVariableObservation() {
      this._batchObservingVariableChanges = true, this._changedVariablesForBatchObs = /* @__PURE__ */ new Set();
    }
    CompleteVariableObservation() {
      this._batchObservingVariableChanges = false;
      let t5 = /* @__PURE__ */ new Map();
      if (null != this._changedVariablesForBatchObs) for (let t6 of this._changedVariablesForBatchObs) {
        let e2 = this._globalVariables.get(t6);
        this.variableChangedEvent(t6, e2);
      }
      if (null != this.patch) for (let e2 of this.patch.changedVariables) {
        let n2 = this.patch.TryGetGlobal(e2, null);
        n2.exists && t5.set(e2, n2);
      }
      return this._changedVariablesForBatchObs = null, t5;
    }
    NotifyObservers(t5) {
      for (const [e2, n2] of t5) this.variableChangedEvent(e2, n2);
    }
    get callStack() {
      return this._callStack;
    }
    set callStack(t5) {
      this._callStack = t5;
    }
    $(t5, e2) {
      if (void 0 === e2) {
        let e3 = null;
        return null !== this.patch && (e3 = this.patch.TryGetGlobal(t5, null), e3.exists) ? e3.result.valueObject : (e3 = this._globalVariables.get(t5), void 0 === e3 && (e3 = this._defaultGlobalVariables.get(t5)), void 0 !== e3 ? e3.valueObject : null);
      }
      {
        if (void 0 === this._defaultGlobalVariables.get(t5)) throw new _("Cannot assign to a variable (" + t5 + ") that hasn't been declared in the story");
        let n2 = A.Create(e2);
        if (null == n2) throw null == e2 ? new Error("Cannot pass null to VariableState") : new Error("Invalid value passed to VariableState: " + e2.toString());
        this.SetGlobal(t5, n2);
      }
    }
    constructor(t5, e2) {
      super(), this.variableChangedEventCallbacks = [], this.patch = null, this._defaultGlobalVariables = /* @__PURE__ */ new Map(), this._changedVariablesForBatchObs = /* @__PURE__ */ new Set(), this._batchObservingVariableChanges = false, this._globalVariables = /* @__PURE__ */ new Map(), this._callStack = t5, this._listDefsOrigin = e2;
      try {
        return new Proxy(this, { get: (t6, e3) => e3 in t6 ? t6[e3] : t6.$(e3), set: (t6, e3, n2) => (e3 in t6 ? t6[e3] = n2 : t6.$(e3, n2), true), ownKeys: (t6) => [.../* @__PURE__ */ new Set([...t6._defaultGlobalVariables.keys(), ...t6._globalVariables.keys()])], getOwnPropertyDescriptor: (t6, e3) => ({ enumerable: true, configurable: true, value: t6.$(e3) }) });
      } catch (t6) {
      }
    }
    ApplyPatch() {
      if (null === this.patch) return v("this.patch");
      for (let [t5, e2] of this.patch.globals) this._globalVariables.set(t5, e2);
      if (null !== this._changedVariablesForBatchObs) for (let t5 of this.patch.changedVariables) this._changedVariablesForBatchObs.add(t5);
      this.patch = null;
    }
    SetJsonToken(t5) {
      this._globalVariables.clear();
      for (let [e2, n2] of this._defaultGlobalVariables) {
        let i2 = t5[e2];
        if (void 0 !== i2) {
          let t6 = Ht.JTokenToRuntimeObject(i2);
          if (null === t6) return v("tokenInkObject");
          this._globalVariables.set(e2, t6);
        } else this._globalVariables.set(e2, n2);
      }
    }
    WriteJson(t5) {
      t5.WriteObjectStart();
      for (let [e2, n2] of this._globalVariables) {
        let i2 = e2, r2 = n2;
        if (_zt.dontSaveDefaultValues && this._defaultGlobalVariables.has(i2)) {
          let t6 = this._defaultGlobalVariables.get(i2);
          if (this.RuntimeObjectsEqual(r2, t6)) continue;
        }
        t5.WritePropertyStart(i2), Ht.WriteRuntimeObject(t5, r2), t5.WritePropertyEnd();
      }
      t5.WriteObjectEnd();
    }
    RuntimeObjectsEqual(t5, e2) {
      if (null === t5) return v("obj1");
      if (null === e2) return v("obj2");
      if (t5.constructor !== e2.constructor) return false;
      let n2 = r(t5, x);
      if (null !== n2) return n2.value === s(e2, x).value;
      let i2 = r(t5, P);
      if (null !== i2) return i2.value === s(e2, P).value;
      let a2 = r(t5, N);
      if (null !== a2) return a2.value === s(e2, N).value;
      let o2 = r(t5, A), h2 = r(e2, A);
      if (null !== o2 && null !== h2) return l(o2.valueObject) && l(h2.valueObject) ? o2.valueObject.Equals(h2.valueObject) : o2.valueObject === h2.valueObject;
      throw new Error("FastRoughDefinitelyEquals: Unsupported runtime object type: " + t5.constructor.name);
    }
    GetVariableWithName(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : -1, n2 = this.GetRawVariableWithName(t5, e2), i2 = r(n2, F);
      return null !== i2 && (n2 = this.ValueAtVariablePointer(i2)), n2;
    }
    TryGetDefaultVariableValue(t5) {
      let e2 = E(this._defaultGlobalVariables, t5, null);
      return e2.exists ? e2.result : null;
    }
    GlobalVariableExistsWithName(t5) {
      return this._globalVariables.has(t5) || null !== this._defaultGlobalVariables && this._defaultGlobalVariables.has(t5);
    }
    GetRawVariableWithName(t5, e2) {
      let n2 = null;
      if (0 == e2 || -1 == e2) {
        let e3 = null;
        if (null !== this.patch && (e3 = this.patch.TryGetGlobal(t5, null), e3.exists)) return e3.result;
        if (e3 = E(this._globalVariables, t5, null), e3.exists) return e3.result;
        if (null !== this._defaultGlobalVariables && (e3 = E(this._defaultGlobalVariables, t5, null), e3.exists)) return e3.result;
        if (null === this._listDefsOrigin) return v("VariablesState._listDefsOrigin");
        let n3 = this._listDefsOrigin.FindSingleItemListWithName(t5);
        if (n3) return n3;
      }
      return n2 = this._callStack.GetTemporaryVariableWithName(t5, e2), n2;
    }
    ValueAtVariablePointer(t5) {
      return this.GetVariableWithName(t5.variableName, t5.contextIndex);
    }
    Assign(t5, e2) {
      let n2 = t5.variableName;
      if (null === n2) return v("name");
      let i2 = -1, s2 = false;
      if (s2 = t5.isNewDeclaration ? t5.isGlobal : this.GlobalVariableExistsWithName(n2), t5.isNewDeclaration) {
        let t6 = r(e2, F);
        if (null !== t6) {
          e2 = this.ResolveVariablePointer(t6);
        }
      } else {
        let t6 = null;
        do {
          t6 = r(this.GetRawVariableWithName(n2, i2), F), null != t6 && (n2 = t6.variableName, i2 = t6.contextIndex, s2 = 0 == i2);
        } while (null != t6);
      }
      s2 ? this.SetGlobal(n2, e2) : this._callStack.SetTemporaryVariable(n2, e2, t5.isNewDeclaration, i2);
    }
    SnapshotDefaultGlobals() {
      this._defaultGlobalVariables = new Map(this._globalVariables);
    }
    RetainListOriginsForAssignment(t5, e2) {
      let n2 = s(t5, W), i2 = s(e2, W);
      n2.value && i2.value && 0 == i2.value.Count && i2.value.SetInitialOriginNames(n2.value.originNames);
    }
    SetGlobal(t5, e2) {
      let n2 = null;
      if (null === this.patch && (n2 = E(this._globalVariables, t5, null)), null !== this.patch && (n2 = this.patch.TryGetGlobal(t5, null), n2.exists || (n2 = E(this._globalVariables, t5, null))), W.RetainListOriginsForAssignment(n2.result, e2), null === t5) return v("variableName");
      if (null !== this.patch ? this.patch.SetGlobal(t5, e2) : this._globalVariables.set(t5, e2), null !== this.variableChangedEvent && null !== n2 && e2 !== n2.result) if (this._batchObservingVariableChanges) {
        if (null === this._changedVariablesForBatchObs) return v("this._changedVariablesForBatchObs");
        null !== this.patch ? this.patch.AddChangedVariable(t5) : null !== this._changedVariablesForBatchObs && this._changedVariablesForBatchObs.add(t5);
      } else this.variableChangedEvent(t5, e2);
    }
    ResolveVariablePointer(t5) {
      let e2 = t5.contextIndex;
      -1 == e2 && (e2 = this.GetContextIndexOfVariableNamed(t5.variableName));
      let n2 = r(this.GetRawVariableWithName(t5.variableName, e2), F);
      return null != n2 ? n2 : new F(t5.variableName, e2);
    }
    GetContextIndexOfVariableNamed(t5) {
      return this.GlobalVariableExistsWithName(t5) ? 0 : this._callStack.currentElementIndex;
    }
    ObserveVariableChange(t5) {
      this.variableChangedEventCallbacks.push(t5);
    }
  };
  zt.dontSaveDefaultValues = true;
  var Xt = class {
    constructor(t5) {
      this.seed = t5 % 2147483647, this.seed <= 0 && (this.seed += 2147483646);
    }
    next() {
      return this.seed = 48271 * this.seed % 2147483647;
    }
    nextFloat() {
      return (this.next() - 1) / 2147483646;
    }
  };
  var Yt = class {
    get globals() {
      return this._globals;
    }
    get changedVariables() {
      return this._changedVariables;
    }
    get visitCounts() {
      return this._visitCounts;
    }
    get turnIndices() {
      return this._turnIndices;
    }
    constructor() {
      if (this._changedVariables = /* @__PURE__ */ new Set(), this._visitCounts = /* @__PURE__ */ new Map(), this._turnIndices = /* @__PURE__ */ new Map(), 1 === arguments.length && null !== arguments[0]) {
        let t5 = arguments[0];
        this._globals = new Map(t5._globals), this._changedVariables = new Set(t5._changedVariables), this._visitCounts = new Map(t5._visitCounts), this._turnIndices = new Map(t5._turnIndices);
      } else this._globals = /* @__PURE__ */ new Map(), this._changedVariables = /* @__PURE__ */ new Set(), this._visitCounts = /* @__PURE__ */ new Map(), this._turnIndices = /* @__PURE__ */ new Map();
    }
    TryGetGlobal(t5, e2) {
      return null !== t5 && this._globals.has(t5) ? { result: this._globals.get(t5), exists: true } : { result: e2, exists: false };
    }
    SetGlobal(t5, e2) {
      this._globals.set(t5, e2);
    }
    AddChangedVariable(t5) {
      return this._changedVariables.add(t5);
    }
    TryGetVisitCount(t5, e2) {
      return this._visitCounts.has(t5) ? { result: this._visitCounts.get(t5), exists: true } : { result: e2, exists: false };
    }
    SetVisitCount(t5, e2) {
      this._visitCounts.set(t5, e2);
    }
    SetTurnIndex(t5, e2) {
      this._turnIndices.set(t5, e2);
    }
    TryGetTurnIndex(t5, e2) {
      return this._turnIndices.has(t5) ? { result: this._turnIndices.get(t5), exists: true } : { result: e2, exists: false };
    }
  };
  var Zt = class _Zt {
    static TextToDictionary(t5) {
      return new _Zt.Reader(t5).ToDictionary();
    }
    static TextToArray(t5) {
      return new _Zt.Reader(t5).ToArray();
    }
  };
  !(function(t5) {
    t5.Reader = class {
      constructor(t6) {
        if (JSON.parse("0", ((t7, e3, n2) => null != n2))) {
          const e3 = (t7, e4, n2) => Number.isInteger(e4) && n2.source.endsWith(".0") ? n2.source + "f" : e4;
          this._rootObject = JSON.parse(t6, e3);
        } else {
          const e3 = t6.replace(/(,\s*)([0-9]+\.[0]+)([,]*)/g, '$1"$2f"$3');
          this._rootObject = JSON.parse(e3);
        }
      }
      ToDictionary() {
        return this._rootObject;
      }
      ToArray() {
        return this._rootObject;
      }
    };
    class e2 {
      constructor() {
        this._currentPropertyName = null, this._currentString = null, this._stateStack = [], this._collectionStack = [], this._propertyNameStack = [], this._jsonObject = null;
      }
      WriteObject(t6) {
        this.WriteObjectStart(), t6(this), this.WriteObjectEnd();
      }
      WriteObjectStart() {
        this.StartNewObject(true);
        let e3 = {};
        if (this.state === t5.Writer.State.Property) {
          this.Assert(null !== this.currentCollection), this.Assert(null !== this.currentPropertyName);
          let t6 = this._propertyNameStack.pop();
          this.currentCollection[t6] = e3, this._collectionStack.push(e3);
        } else this.state === t5.Writer.State.Array ? (this.Assert(null !== this.currentCollection), this.currentCollection.push(e3), this._collectionStack.push(e3)) : (this.Assert(this.state === t5.Writer.State.None), this._jsonObject = e3, this._collectionStack.push(e3));
        this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.Object));
      }
      WriteObjectEnd() {
        this.Assert(this.state === t5.Writer.State.Object), this._collectionStack.pop(), this._stateStack.pop();
      }
      WriteProperty(t6, e3) {
        if (this.WritePropertyStart(t6), arguments[1] instanceof Function) {
          (0, arguments[1])(this);
        } else {
          let t7 = arguments[1];
          this.Write(t7);
        }
        this.WritePropertyEnd();
      }
      WriteIntProperty(t6, e3) {
        this.WritePropertyStart(t6), this.WriteInt(e3), this.WritePropertyEnd();
      }
      WriteFloatProperty(t6, e3) {
        this.WritePropertyStart(t6), this.WriteFloat(e3), this.WritePropertyEnd();
      }
      WritePropertyStart(e3) {
        this.Assert(this.state === t5.Writer.State.Object), this._propertyNameStack.push(e3), this.IncrementChildCount(), this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.Property));
      }
      WritePropertyEnd() {
        this.Assert(this.state === t5.Writer.State.Property), this.Assert(1 === this.childCount), this._stateStack.pop();
      }
      WritePropertyNameStart() {
        this.Assert(this.state === t5.Writer.State.Object), this.IncrementChildCount(), this._currentPropertyName = "", this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.Property)), this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.PropertyName));
      }
      WritePropertyNameEnd() {
        this.Assert(this.state === t5.Writer.State.PropertyName), this.Assert(null !== this._currentPropertyName), this._propertyNameStack.push(this._currentPropertyName), this._currentPropertyName = null, this._stateStack.pop();
      }
      WritePropertyNameInner(e3) {
        this.Assert(this.state === t5.Writer.State.PropertyName), this.Assert(null !== this._currentPropertyName), this._currentPropertyName += e3;
      }
      WriteArrayStart() {
        this.StartNewObject(true);
        let e3 = [];
        if (this.state === t5.Writer.State.Property) {
          this.Assert(null !== this.currentCollection), this.Assert(null !== this.currentPropertyName);
          let t6 = this._propertyNameStack.pop();
          this.currentCollection[t6] = e3, this._collectionStack.push(e3);
        } else this.state === t5.Writer.State.Array ? (this.Assert(null !== this.currentCollection), this.currentCollection.push(e3), this._collectionStack.push(e3)) : (this.Assert(this.state === t5.Writer.State.None), this._jsonObject = e3, this._collectionStack.push(e3));
        this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.Array));
      }
      WriteArrayEnd() {
        this.Assert(this.state === t5.Writer.State.Array), this._collectionStack.pop(), this._stateStack.pop();
      }
      Write(t6) {
        null !== t6 ? (this.StartNewObject(false), this._addToCurrentObject(t6)) : console.error("Warning: trying to write a null value");
      }
      WriteBool(t6) {
        null !== t6 && (this.StartNewObject(false), this._addToCurrentObject(t6));
      }
      WriteInt(t6) {
        null !== t6 && (this.StartNewObject(false), this._addToCurrentObject(Math.floor(t6)));
      }
      WriteFloat(t6) {
        null !== t6 && (this.StartNewObject(false), t6 == Number.POSITIVE_INFINITY ? this._addToCurrentObject(34e37) : t6 == Number.NEGATIVE_INFINITY ? this._addToCurrentObject(-34e37) : isNaN(t6) ? this._addToCurrentObject(0) : this._addToCurrentObject(t6));
      }
      WriteNull() {
        this.StartNewObject(false), this._addToCurrentObject(null);
      }
      WriteStringStart() {
        this.StartNewObject(false), this._currentString = "", this._stateStack.push(new t5.Writer.StateElement(t5.Writer.State.String));
      }
      WriteStringEnd() {
        this.Assert(this.state == t5.Writer.State.String), this._stateStack.pop(), this._addToCurrentObject(this._currentString), this._currentString = null;
      }
      WriteStringInner(e3) {
        this.Assert(this.state === t5.Writer.State.String), null !== e3 ? this._currentString += e3 : console.error("Warning: trying to write a null string");
      }
      toString() {
        return null === this._jsonObject ? "" : JSON.stringify(this._jsonObject);
      }
      StartNewObject(e3) {
        e3 ? this.Assert(this.state === t5.Writer.State.None || this.state === t5.Writer.State.Property || this.state === t5.Writer.State.Array) : this.Assert(this.state === t5.Writer.State.Property || this.state === t5.Writer.State.Array), this.state === t5.Writer.State.Property && this.Assert(0 === this.childCount), this.state !== t5.Writer.State.Array && this.state !== t5.Writer.State.Property || this.IncrementChildCount();
      }
      get state() {
        return this._stateStack.length > 0 ? this._stateStack[this._stateStack.length - 1].type : t5.Writer.State.None;
      }
      get childCount() {
        return this._stateStack.length > 0 ? this._stateStack[this._stateStack.length - 1].childCount : 0;
      }
      get currentCollection() {
        return this._collectionStack.length > 0 ? this._collectionStack[this._collectionStack.length - 1] : null;
      }
      get currentPropertyName() {
        return this._propertyNameStack.length > 0 ? this._propertyNameStack[this._propertyNameStack.length - 1] : null;
      }
      IncrementChildCount() {
        this.Assert(this._stateStack.length > 0);
        let t6 = this._stateStack.pop();
        t6.childCount++, this._stateStack.push(t6);
      }
      Assert(t6) {
        if (!t6) throw Error("Assert failed while writing JSON");
      }
      _addToCurrentObject(e3) {
        this.Assert(null !== this.currentCollection), this.state === t5.Writer.State.Array ? (this.Assert(Array.isArray(this.currentCollection)), this.currentCollection.push(e3)) : this.state === t5.Writer.State.Property && (this.Assert(!Array.isArray(this.currentCollection)), this.Assert(null !== this.currentPropertyName), this.currentCollection[this.currentPropertyName] = e3, this._propertyNameStack.pop());
      }
    }
    t5.Writer = e2, (function(e3) {
      var n2;
      (n2 = e3.State || (e3.State = {}))[n2.None = 0] = "None", n2[n2.Object = 1] = "Object", n2[n2.Array = 2] = "Array", n2[n2.Property = 3] = "Property", n2[n2.PropertyName = 4] = "PropertyName", n2[n2.String = 5] = "String";
      e3.StateElement = class {
        constructor(e4) {
          this.type = t5.Writer.State.None, this.childCount = 0, this.type = e4;
        }
      };
    })(e2 = t5.Writer || (t5.Writer = {}));
  })(Zt || (Zt = {}));
  var Qt = class {
    constructor() {
      let t5 = arguments[0], e2 = arguments[1];
      if (this.name = t5, this.callStack = new Jt(e2), arguments[2]) {
        let t6 = arguments[2];
        this.callStack.SetJsonToken(t6.callstack, e2), this.outputStream = Ht.JArrayToRuntimeObjList(t6.outputStream), this.currentChoices = Ht.JArrayToRuntimeObjList(t6.currentChoices);
        let n2 = t6.choiceThreads;
        void 0 !== n2 && this.LoadFlowChoiceThreads(n2, e2);
      } else this.outputStream = [], this.currentChoices = [];
    }
    WriteJson(t5) {
      t5.WriteObjectStart(), t5.WriteProperty("callstack", ((t6) => this.callStack.WriteJson(t6))), t5.WriteProperty("outputStream", ((t6) => Ht.WriteListRuntimeObjs(t6, this.outputStream)));
      let e2 = false;
      for (let n2 of this.currentChoices) {
        if (null === n2.threadAtGeneration) return v("c.threadAtGeneration");
        n2.originalThreadIndex = n2.threadAtGeneration.threadIndex, null === this.callStack.ThreadWithIndex(n2.originalThreadIndex) && (e2 || (e2 = true, t5.WritePropertyStart("choiceThreads"), t5.WriteObjectStart()), t5.WritePropertyStart(n2.originalThreadIndex), n2.threadAtGeneration.WriteJson(t5), t5.WritePropertyEnd());
      }
      e2 && (t5.WriteObjectEnd(), t5.WritePropertyEnd()), t5.WriteProperty("currentChoices", ((t6) => {
        t6.WriteArrayStart();
        for (let e3 of this.currentChoices) Ht.WriteChoice(t6, e3);
        t6.WriteArrayEnd();
      })), t5.WriteObjectEnd();
    }
    LoadFlowChoiceThreads(t5, e2) {
      for (let n2 of this.currentChoices) {
        let i2 = this.callStack.ThreadWithIndex(n2.originalThreadIndex);
        if (null !== i2) n2.threadAtGeneration = i2.Copy();
        else {
          let i3 = t5[`${n2.originalThreadIndex}`];
          n2.threadAtGeneration = new Jt.Thread(i3, e2);
        }
      }
    }
  };
  var te = class _te {
    ToJson() {
      let t5 = new Zt.Writer();
      return this.WriteJson(t5), t5.toString();
    }
    toJson() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] && arguments[0];
      return this.ToJson(t5);
    }
    LoadJson(t5) {
      let e2 = Zt.TextToDictionary(t5);
      this.LoadJsonObj(e2), null !== this.onDidLoadState && this.onDidLoadState();
    }
    VisitCountAtPathString(t5) {
      let e2;
      if (null !== this._patch) {
        let n2 = this.story.ContentAtPath(new p(t5)).container;
        if (null === n2) throw new Error("Content at path not found: " + t5);
        if (e2 = this._patch.TryGetVisitCount(n2, 0), e2.exists) return e2.result;
      }
      return e2 = E(this._visitCounts, t5, null), e2.exists ? e2.result : 0;
    }
    VisitCountForContainer(t5) {
      if (null === t5) return v("container");
      if (!t5.visitsShouldBeCounted) return this.story.Error("Read count for target (" + t5.name + " - on " + t5.debugMetadata + ") unknown. The story may need to be compiled with countAllVisits flag (-c)."), 0;
      if (null !== this._patch) {
        let e3 = this._patch.TryGetVisitCount(t5, 0);
        if (e3.exists) return e3.result;
      }
      let e2 = t5.path.toString(), n2 = E(this._visitCounts, e2, null);
      return n2.exists ? n2.result : 0;
    }
    IncrementVisitCountForContainer(t5) {
      if (null !== this._patch) {
        let e3 = this.VisitCountForContainer(t5);
        return e3++, void this._patch.SetVisitCount(t5, e3);
      }
      let e2 = t5.path.toString(), n2 = E(this._visitCounts, e2, null);
      n2.exists ? this._visitCounts.set(e2, n2.result + 1) : this._visitCounts.set(e2, 1);
    }
    RecordTurnIndexVisitToContainer(t5) {
      if (null !== this._patch) return void this._patch.SetTurnIndex(t5, this.currentTurnIndex);
      let e2 = t5.path.toString();
      this._turnIndices.set(e2, this.currentTurnIndex);
    }
    TurnsSinceForContainer(t5) {
      if (t5.turnIndexShouldBeCounted || this.story.Error("TURNS_SINCE() for target (" + t5.name + " - on " + t5.debugMetadata + ") unknown. The story may need to be compiled with countAllVisits flag (-c)."), null !== this._patch) {
        let e3 = this._patch.TryGetTurnIndex(t5, 0);
        if (e3.exists) return this.currentTurnIndex - e3.result;
      }
      let e2 = t5.path.toString(), n2 = E(this._turnIndices, e2, 0);
      return n2.exists ? this.currentTurnIndex - n2.result : -1;
    }
    get callstackDepth() {
      return this.callStack.depth;
    }
    get outputStream() {
      return this._currentFlow.outputStream;
    }
    get currentChoices() {
      return this.canContinue ? [] : this._currentFlow.currentChoices;
    }
    get generatedChoices() {
      return this._currentFlow.currentChoices;
    }
    get currentErrors() {
      return this._currentErrors;
    }
    get currentWarnings() {
      return this._currentWarnings;
    }
    get variablesState() {
      return this._variablesState;
    }
    set variablesState(t5) {
      this._variablesState = t5;
    }
    get callStack() {
      return this._currentFlow.callStack;
    }
    get evaluationStack() {
      return this._evaluationStack;
    }
    get currentTurnIndex() {
      return this._currentTurnIndex;
    }
    set currentTurnIndex(t5) {
      this._currentTurnIndex = t5;
    }
    get currentPathString() {
      let t5 = this.currentPointer;
      return t5.isNull ? null : null === t5.path ? v("pointer.path") : t5.path.toString();
    }
    get previousPathString() {
      let t5 = this.previousPointer;
      return t5.isNull ? null : null === t5.path ? v("previousPointer.path") : t5.path.toString();
    }
    get currentPointer() {
      return this.callStack.currentElement.currentPointer.copy();
    }
    set currentPointer(t5) {
      this.callStack.currentElement.currentPointer = t5.copy();
    }
    get previousPointer() {
      return this.callStack.currentThread.previousPointer.copy();
    }
    set previousPointer(t5) {
      this.callStack.currentThread.previousPointer = t5.copy();
    }
    get canContinue() {
      return !this.currentPointer.isNull && !this.hasError;
    }
    get hasError() {
      return null != this.currentErrors && this.currentErrors.length > 0;
    }
    get hasWarning() {
      return null != this.currentWarnings && this.currentWarnings.length > 0;
    }
    get currentText() {
      if (this._outputStreamTextDirty) {
        let t5 = new y(), e2 = false;
        for (let n2 of this.outputStream) {
          let i2 = r(n2, O);
          if (e2 || null === i2) {
            let t6 = r(n2, D);
            null !== t6 && (t6.commandType == D.CommandType.BeginTag ? e2 = true : t6.commandType == D.CommandType.EndTag && (e2 = false));
          } else t5.Append(i2.value);
        }
        this._currentText = this.CleanOutputWhitespace(t5.toString()), this._outputStreamTextDirty = false;
      }
      return this._currentText;
    }
    CleanOutputWhitespace(t5) {
      let e2 = new y(), n2 = -1, i2 = 0;
      for (let r2 = 0; r2 < t5.length; r2++) {
        let s2 = t5.charAt(r2), a2 = " " == s2 || "	" == s2;
        a2 && -1 == n2 && (n2 = r2), a2 || ("\n" != s2 && n2 > 0 && n2 != i2 && e2.Append(" "), n2 = -1), "\n" == s2 && (i2 = r2 + 1), a2 || e2.Append(s2);
      }
      return e2.toString();
    }
    get currentTags() {
      if (this._outputStreamTagsDirty) {
        this._currentTags = [];
        let t5 = false, e2 = new y();
        for (let n2 of this.outputStream) {
          let i2 = r(n2, D);
          if (null != i2) {
            if (i2.commandType == D.CommandType.BeginTag) {
              if (t5 && e2.Length > 0) {
                let t6 = this.CleanOutputWhitespace(e2.toString());
                this._currentTags.push(t6), e2.Clear();
              }
              t5 = true;
            } else if (i2.commandType == D.CommandType.EndTag) {
              if (e2.Length > 0) {
                let t6 = this.CleanOutputWhitespace(e2.toString());
                this._currentTags.push(t6), e2.Clear();
              }
              t5 = false;
            }
          } else if (t5) {
            let t6 = r(n2, O);
            null !== t6 && e2.Append(t6.value);
          } else {
            let t6 = r(n2, qt);
            null != t6 && null != t6.text && t6.text.length > 0 && this._currentTags.push(t6.text);
          }
        }
        if (e2.Length > 0) {
          let t6 = this.CleanOutputWhitespace(e2.toString());
          this._currentTags.push(t6), e2.Clear();
        }
        this._outputStreamTagsDirty = false;
      }
      return this._currentTags;
    }
    get currentFlowName() {
      return this._currentFlow.name;
    }
    get currentFlowIsDefaultFlow() {
      return this._currentFlow.name == this.kDefaultFlowName;
    }
    get aliveFlowNames() {
      if (this._aliveFlowNamesDirty) {
        if (this._aliveFlowNames = [], null != this._namedFlows) for (let t5 of this._namedFlows.keys()) t5 != this.kDefaultFlowName && this._aliveFlowNames.push(t5);
        this._aliveFlowNamesDirty = false;
      }
      return this._aliveFlowNames;
    }
    get inExpressionEvaluation() {
      return this.callStack.currentElement.inExpressionEvaluation;
    }
    set inExpressionEvaluation(t5) {
      this.callStack.currentElement.inExpressionEvaluation = t5;
    }
    constructor(t5) {
      this.kInkSaveStateVersion = 10, this.kMinCompatibleLoadVersion = 8, this.onDidLoadState = null, this._currentErrors = null, this._currentWarnings = null, this.divertedPointer = K.Null, this._currentTurnIndex = 0, this.storySeed = 0, this.previousRandom = 0, this.didSafeExit = false, this._currentText = null, this._currentTags = null, this._outputStreamTextDirty = true, this._outputStreamTagsDirty = true, this._patch = null, this._aliveFlowNames = null, this._namedFlows = null, this.kDefaultFlowName = "DEFAULT_FLOW", this._aliveFlowNamesDirty = true, this.story = t5, this._currentFlow = new Qt(this.kDefaultFlowName, t5), this.OutputStreamDirty(), this._aliveFlowNamesDirty = true, this._evaluationStack = [], this._variablesState = new zt(this.callStack, t5.listDefinitions), this._visitCounts = /* @__PURE__ */ new Map(), this._turnIndices = /* @__PURE__ */ new Map(), this.currentTurnIndex = -1;
      let e2 = (/* @__PURE__ */ new Date()).getTime();
      this.storySeed = new Xt(e2).next() % 100, this.previousRandom = 0, this.GoToStart();
    }
    GoToStart() {
      this.callStack.currentElement.currentPointer = K.StartOf(this.story.mainContentContainer);
    }
    SwitchFlow_Internal(t5) {
      if (null === t5) throw new Error("Must pass a non-null string to Story.SwitchFlow");
      if (null === this._namedFlows && (this._namedFlows = /* @__PURE__ */ new Map(), this._namedFlows.set(this.kDefaultFlowName, this._currentFlow)), t5 === this._currentFlow.name) return;
      let e2, n2 = E(this._namedFlows, t5, null);
      n2.exists ? e2 = n2.result : (e2 = new Qt(t5, this.story), this._namedFlows.set(t5, e2), this._aliveFlowNamesDirty = true), this._currentFlow = e2, this.variablesState.callStack = this._currentFlow.callStack, this.OutputStreamDirty();
    }
    SwitchToDefaultFlow_Internal() {
      null !== this._namedFlows && this.SwitchFlow_Internal(this.kDefaultFlowName);
    }
    RemoveFlow_Internal(t5) {
      if (null === t5) throw new Error("Must pass a non-null string to Story.DestroyFlow");
      if (t5 === this.kDefaultFlowName) throw new Error("Cannot destroy default flow");
      if (this._currentFlow.name === t5 && this.SwitchToDefaultFlow_Internal(), null === this._namedFlows) return v("this._namedFlows");
      this._namedFlows.delete(t5), this._aliveFlowNamesDirty = true;
    }
    CopyAndStartPatching(t5) {
      let e2 = new _te(this.story);
      if (e2._patch = new Yt(this._patch), e2._currentFlow.name = this._currentFlow.name, e2._currentFlow.callStack = new Jt(this._currentFlow.callStack), e2._currentFlow.outputStream.push(...this._currentFlow.outputStream), e2.OutputStreamDirty(), t5) for (let t6 of this._currentFlow.currentChoices) e2._currentFlow.currentChoices.push(t6.Clone());
      else e2._currentFlow.currentChoices.push(...this._currentFlow.currentChoices);
      if (null !== this._namedFlows) {
        e2._namedFlows = /* @__PURE__ */ new Map();
        for (let [t6, n2] of this._namedFlows) e2._namedFlows.set(t6, n2), e2._aliveFlowNamesDirty = true;
        e2._namedFlows.set(this._currentFlow.name, e2._currentFlow);
      }
      return this.hasError && (e2._currentErrors = [], e2._currentErrors.push(...this.currentErrors || [])), this.hasWarning && (e2._currentWarnings = [], e2._currentWarnings.push(...this.currentWarnings || [])), e2.variablesState = this.variablesState, e2.variablesState.callStack = e2.callStack, e2.variablesState.patch = e2._patch, e2.evaluationStack.push(...this.evaluationStack), this.divertedPointer.isNull || (e2.divertedPointer = this.divertedPointer.copy()), e2.previousPointer = this.previousPointer.copy(), e2._visitCounts = this._visitCounts, e2._turnIndices = this._turnIndices, e2.currentTurnIndex = this.currentTurnIndex, e2.storySeed = this.storySeed, e2.previousRandom = this.previousRandom, e2.didSafeExit = this.didSafeExit, e2;
    }
    RestoreAfterPatch() {
      this.variablesState.callStack = this.callStack, this.variablesState.patch = this._patch;
    }
    ApplyAnyPatch() {
      if (null !== this._patch) {
        this.variablesState.ApplyPatch();
        for (let [t5, e2] of this._patch.visitCounts) this.ApplyCountChanges(t5, e2, true);
        for (let [t5, e2] of this._patch.turnIndices) this.ApplyCountChanges(t5, e2, false);
        this._patch = null;
      }
    }
    ApplyCountChanges(t5, e2, n2) {
      (n2 ? this._visitCounts : this._turnIndices).set(t5.path.toString(), e2);
    }
    WriteJson(t5) {
      if (t5.WriteObjectStart(), t5.WritePropertyStart("flows"), t5.WriteObjectStart(), null !== this._namedFlows) for (let [e2, n2] of this._namedFlows) t5.WriteProperty(e2, ((t6) => n2.WriteJson(t6)));
      else t5.WriteProperty(this._currentFlow.name, ((t6) => this._currentFlow.WriteJson(t6)));
      if (t5.WriteObjectEnd(), t5.WritePropertyEnd(), t5.WriteProperty("currentFlowName", this._currentFlow.name), t5.WriteProperty("variablesState", ((t6) => this.variablesState.WriteJson(t6))), t5.WriteProperty("evalStack", ((t6) => Ht.WriteListRuntimeObjs(t6, this.evaluationStack))), !this.divertedPointer.isNull) {
        if (null === this.divertedPointer.path) return v("divertedPointer");
        t5.WriteProperty("currentDivertTarget", this.divertedPointer.path.componentsString);
      }
      t5.WriteProperty("visitCounts", ((t6) => Ht.WriteIntDictionary(t6, this._visitCounts))), t5.WriteProperty("turnIndices", ((t6) => Ht.WriteIntDictionary(t6, this._turnIndices))), t5.WriteIntProperty("turnIdx", this.currentTurnIndex), t5.WriteIntProperty("storySeed", this.storySeed), t5.WriteIntProperty("previousRandom", this.previousRandom), t5.WriteIntProperty("inkSaveVersion", this.kInkSaveStateVersion), t5.WriteIntProperty("inkFormatVersion", ie.inkVersionCurrent), t5.WriteObjectEnd();
    }
    LoadJsonObj(t5) {
      let e2 = t5, n2 = e2.inkSaveVersion;
      if (null == n2) throw new Error("ink save format incorrect, can't load.");
      if (parseInt(n2) < this.kMinCompatibleLoadVersion) throw new Error("Ink save format isn't compatible with the current version (saw '" + n2 + "', but minimum is " + this.kMinCompatibleLoadVersion + "), so can't load.");
      let i2 = e2.flows;
      if (null != i2) {
        let t6 = i2;
        1 === Object.keys(t6).length ? this._namedFlows = null : null === this._namedFlows ? this._namedFlows = /* @__PURE__ */ new Map() : this._namedFlows.clear();
        let n3 = Object.entries(t6);
        for (let [e3, i3] of n3) {
          let n4 = e3, r3 = i3, s2 = new Qt(n4, this.story, r3);
          if (1 === Object.keys(t6).length) this._currentFlow = new Qt(n4, this.story, r3);
          else {
            if (null === this._namedFlows) return v("this._namedFlows");
            this._namedFlows.set(n4, s2);
          }
        }
        if (null != this._namedFlows && this._namedFlows.size > 1) {
          let t7 = e2.currentFlowName;
          this._currentFlow = this._namedFlows.get(t7);
        }
      } else {
        this._namedFlows = null, this._currentFlow.name = this.kDefaultFlowName, this._currentFlow.callStack.SetJsonToken(e2.callstackThreads, this.story), this._currentFlow.outputStream = Ht.JArrayToRuntimeObjList(e2.outputStream), this._currentFlow.currentChoices = Ht.JArrayToRuntimeObjList(e2.currentChoices);
        let t6 = e2.choiceThreads;
        this._currentFlow.LoadFlowChoiceThreads(t6, this.story);
      }
      this.OutputStreamDirty(), this._aliveFlowNamesDirty = true, this.variablesState.SetJsonToken(e2.variablesState), this.variablesState.callStack = this._currentFlow.callStack, this._evaluationStack = Ht.JArrayToRuntimeObjList(e2.evalStack);
      let r2 = e2.currentDivertTarget;
      if (null != r2) {
        let t6 = new p(r2.toString());
        this.divertedPointer = this.story.PointerAtPath(t6);
      }
      this._visitCounts = Ht.JObjectToIntDictionary(e2.visitCounts), this._turnIndices = Ht.JObjectToIntDictionary(e2.turnIndices), this.currentTurnIndex = parseInt(e2.turnIdx), this.storySeed = parseInt(e2.storySeed), this.previousRandom = parseInt(e2.previousRandom);
    }
    ResetErrors() {
      this._currentErrors = null, this._currentWarnings = null;
    }
    ResetOutput() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      this.outputStream.length = 0, null !== t5 && this.outputStream.push(...t5), this.OutputStreamDirty();
    }
    PushToOutputStream(t5) {
      let e2 = r(t5, O);
      if (null !== e2) {
        let t6 = this.TrySplittingHeadTailWhitespace(e2);
        if (null !== t6) {
          for (let e3 of t6) this.PushToOutputStreamIndividual(e3);
          return void this.OutputStreamDirty();
        }
      }
      this.PushToOutputStreamIndividual(t5), this.OutputStreamDirty();
    }
    PopFromOutputStream(t5) {
      this.outputStream.splice(this.outputStream.length - t5, t5), this.OutputStreamDirty();
    }
    TrySplittingHeadTailWhitespace(t5) {
      let e2 = t5.value;
      if (null === e2) return v("single.value");
      let n2 = -1, i2 = -1;
      for (let t6 = 0; t6 < e2.length; t6++) {
        let r3 = e2[t6];
        if ("\n" != r3) {
          if (" " == r3 || "	" == r3) continue;
          break;
        }
        -1 == n2 && (n2 = t6), i2 = t6;
      }
      let r2 = -1, s2 = -1;
      for (let t6 = e2.length - 1; t6 >= 0; t6--) {
        let n3 = e2[t6];
        if ("\n" != n3) {
          if (" " == n3 || "	" == n3) continue;
          break;
        }
        -1 == r2 && (r2 = t6), s2 = t6;
      }
      if (-1 == n2 && -1 == r2) return null;
      let a2 = [], o2 = 0, l2 = e2.length;
      if (-1 != n2) {
        if (n2 > 0) {
          let t6 = new O(e2.substring(0, n2));
          a2.push(t6);
        }
        a2.push(new O("\n")), o2 = i2 + 1;
      }
      if (-1 != r2 && (l2 = s2), l2 > o2) {
        let t6 = e2.substring(o2, l2);
        a2.push(new O(t6));
      }
      if (-1 != r2 && s2 > i2 && (a2.push(new O("\n")), r2 < e2.length - 1)) {
        let t6 = e2.length - r2 - 1, n3 = new O(e2.substring(r2 + 1, r2 + 1 + t6));
        a2.push(n3);
      }
      return a2;
    }
    PushToOutputStreamIndividual(t5) {
      let e2 = r(t5, kt), n2 = r(t5, O), i2 = true;
      if (e2) this.TrimNewlinesFromOutputStream(), i2 = true;
      else if (n2) {
        let t6 = -1, e3 = this.callStack.currentElement;
        e3.type == g.Function && (t6 = e3.functionStartInOutputStream);
        let r2 = -1;
        for (let e4 = this.outputStream.length - 1; e4 >= 0; e4--) {
          let n3 = this.outputStream[e4], i3 = n3 instanceof D ? n3 : null;
          if (null != (n3 instanceof kt ? n3 : null)) {
            r2 = e4;
            break;
          }
          if (null != i3 && i3.commandType == D.CommandType.BeginString) {
            e4 >= t6 && (t6 = -1);
            break;
          }
        }
        let s2 = -1;
        if (s2 = -1 != r2 && -1 != t6 ? Math.min(t6, r2) : -1 != r2 ? r2 : t6, -1 != s2) {
          if (n2.isNewline) i2 = false;
          else if (n2.isNonWhitespace && (r2 > -1 && this.RemoveExistingGlue(), t6 > -1)) {
            let t7 = this.callStack.elements;
            for (let e4 = t7.length - 1; e4 >= 0; e4--) {
              let n3 = t7[e4];
              if (n3.type != g.Function) break;
              n3.functionStartInOutputStream = -1;
            }
          }
        } else n2.isNewline && (!this.outputStreamEndsInNewline && this.outputStreamContainsContent || (i2 = false));
      }
      if (i2) {
        if (null === t5) return v("obj");
        this.outputStream.push(t5), this.OutputStreamDirty();
      }
    }
    TrimNewlinesFromOutputStream() {
      let t5 = -1, e2 = this.outputStream.length - 1;
      for (; e2 >= 0; ) {
        let n2 = this.outputStream[e2], i2 = r(n2, D), s2 = r(n2, O);
        if (null != i2 || null != s2 && s2.isNonWhitespace) break;
        null != s2 && s2.isNewline && (t5 = e2), e2--;
      }
      if (t5 >= 0) for (e2 = t5; e2 < this.outputStream.length; ) {
        r(this.outputStream[e2], O) ? this.outputStream.splice(e2, 1) : e2++;
      }
      this.OutputStreamDirty();
    }
    RemoveExistingGlue() {
      for (let t5 = this.outputStream.length - 1; t5 >= 0; t5--) {
        let e2 = this.outputStream[t5];
        if (e2 instanceof kt) this.outputStream.splice(t5, 1);
        else if (e2 instanceof D) break;
      }
      this.OutputStreamDirty();
    }
    get outputStreamEndsInNewline() {
      if (this.outputStream.length > 0) for (let t5 = this.outputStream.length - 1; t5 >= 0; t5--) {
        if (this.outputStream[t5] instanceof D) break;
        let e2 = this.outputStream[t5];
        if (e2 instanceof O) {
          if (e2.isNewline) return true;
          if (e2.isNonWhitespace) break;
        }
      }
      return false;
    }
    get outputStreamContainsContent() {
      for (let t5 of this.outputStream) if (t5 instanceof O) return true;
      return false;
    }
    get inStringEvaluation() {
      for (let t5 = this.outputStream.length - 1; t5 >= 0; t5--) {
        let e2 = r(this.outputStream[t5], D);
        if (e2 instanceof D && e2.commandType == D.CommandType.BeginString) return true;
      }
      return false;
    }
    PushEvaluationStack(t5) {
      let e2 = r(t5, W);
      if (e2) {
        let t6 = e2.value;
        if (null === t6) return v("rawList");
        if (null != t6.originNames) {
          t6.origins || (t6.origins = []), t6.origins.length = 0;
          for (let e3 of t6.originNames) {
            if (null === this.story.listDefinitions) return v("StoryState.story.listDefinitions");
            let n2 = this.story.listDefinitions.TryListGetDefinition(e3, null);
            if (null === n2.result) return v("StoryState def.result");
            t6.origins.indexOf(n2.result) < 0 && t6.origins.push(n2.result);
          }
        }
      }
      if (null === t5) return v("obj");
      this.evaluationStack.push(t5);
    }
    PopEvaluationStack(t5) {
      if (void 0 === t5) {
        return o(this.evaluationStack.pop());
      }
      if (t5 > this.evaluationStack.length) throw new Error("trying to pop too many objects");
      return o(this.evaluationStack.splice(this.evaluationStack.length - t5, t5));
    }
    PeekEvaluationStack() {
      return this.evaluationStack[this.evaluationStack.length - 1];
    }
    ForceEnd() {
      this.callStack.Reset(), this._currentFlow.currentChoices.length = 0, this.currentPointer = K.Null, this.previousPointer = K.Null, this.didSafeExit = true;
    }
    TrimWhitespaceFromFunctionEnd() {
      m.Assert(this.callStack.currentElement.type == g.Function);
      let t5 = this.callStack.currentElement.functionStartInOutputStream;
      -1 == t5 && (t5 = 0);
      for (let e2 = this.outputStream.length - 1; e2 >= t5; e2--) {
        let t6 = this.outputStream[e2], n2 = r(t6, O), i2 = r(t6, D);
        if (null != n2) {
          if (i2) break;
          if (!n2.isNewline && !n2.isInlineWhitespace) break;
          this.outputStream.splice(e2, 1), this.OutputStreamDirty();
        }
      }
    }
    PopCallStack() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
      this.callStack.currentElement.type == g.Function && this.TrimWhitespaceFromFunctionEnd(), this.callStack.Pop(t5);
    }
    SetChosenPath(t5, e2) {
      this._currentFlow.currentChoices.length = 0;
      let n2 = this.story.PointerAtPath(t5);
      n2.isNull || -1 != n2.index || (n2.index = 0), this.currentPointer = n2, e2 && this.currentTurnIndex++;
    }
    StartFunctionEvaluationFromGame(t5, e2) {
      this.callStack.Push(g.FunctionEvaluationFromGame, this.evaluationStack.length), this.callStack.currentElement.currentPointer = K.StartOf(t5), this.PassArgumentsToEvaluationStack(e2);
    }
    PassArgumentsToEvaluationStack(t5) {
      if (null !== t5) for (let e2 = 0; e2 < t5.length; e2++) {
        if (!("number" == typeof t5[e2] || "string" == typeof t5[e2] || "boolean" == typeof t5[e2] || t5[e2] instanceof w)) throw new Error("ink arguments when calling EvaluateFunction / ChoosePathStringWithParameters must benumber, string, bool or InkList. Argument was " + (null === o(t5[e2]) ? "null" : t5[e2].constructor.name));
        this.PushEvaluationStack(A.Create(t5[e2]));
      }
    }
    TryExitFunctionEvaluationFromGame() {
      return this.callStack.currentElement.type == g.FunctionEvaluationFromGame && (this.currentPointer = K.Null, this.didSafeExit = true, true);
    }
    CompleteFunctionEvaluationFromGame() {
      if (this.callStack.currentElement.type != g.FunctionEvaluationFromGame) throw new Error("Expected external function evaluation to be complete. Stack trace: " + this.callStack.callStackTrace);
      let t5 = this.callStack.currentElement.evaluationStackHeightWhenPushed, e2 = null;
      for (; this.evaluationStack.length > t5; ) {
        let t6 = this.PopEvaluationStack();
        null === e2 && (e2 = t6);
      }
      if (this.PopCallStack(g.FunctionEvaluationFromGame), e2) {
        if (e2 instanceof V) return null;
        let t6 = s(e2, A);
        return t6.valueType == f.DivertTarget ? "-> " + t6.valueObject.toString() : t6.valueObject;
      }
      return null;
    }
    AddError(t5, e2) {
      e2 ? (null == this._currentWarnings && (this._currentWarnings = []), this._currentWarnings.push(t5)) : (null == this._currentErrors && (this._currentErrors = []), this._currentErrors.push(t5));
    }
    OutputStreamDirty() {
      this._outputStreamTextDirty = true, this._outputStreamTagsDirty = true;
    }
  };
  var ee = class {
    constructor() {
      this.startTime = void 0;
    }
    get ElapsedMilliseconds() {
      return void 0 === this.startTime ? 0 : (/* @__PURE__ */ new Date()).getTime() - this.startTime;
    }
    Start() {
      this.startTime = (/* @__PURE__ */ new Date()).getTime();
    }
    Stop() {
      this.startTime = void 0;
    }
  };
  var ne;
  !(function(t5) {
    t5[t5.Author = 0] = "Author", t5[t5.Warning = 1] = "Warning", t5[t5.Error = 2] = "Error";
  })(ne || (ne = {})), Number.isInteger || (Number.isInteger = function(t5) {
    return "number" == typeof t5 && isFinite(t5) && t5 > -9007199254740992 && t5 < 9007199254740992 && Math.floor(t5) === t5;
  });
  var ie = class t4 extends S {
    get currentChoices() {
      let t5 = [];
      if (null === this._state) return v("this._state");
      for (let e2 of this._state.currentChoices) e2.isInvisibleDefault || (e2.index = t5.length, t5.push(e2));
      return t5;
    }
    get currentText() {
      return this.IfAsyncWeCant("call currentText since it's a work in progress"), this.state.currentText;
    }
    get currentTags() {
      return this.IfAsyncWeCant("call currentTags since it's a work in progress"), this.state.currentTags;
    }
    get currentErrors() {
      return this.state.currentErrors;
    }
    get currentWarnings() {
      return this.state.currentWarnings;
    }
    get currentFlowName() {
      return this.state.currentFlowName;
    }
    get currentFlowIsDefaultFlow() {
      return this.state.currentFlowIsDefaultFlow;
    }
    get aliveFlowNames() {
      return this.state.aliveFlowNames;
    }
    get hasError() {
      return this.state.hasError;
    }
    get hasWarning() {
      return this.state.hasWarning;
    }
    get variablesState() {
      return this.state.variablesState;
    }
    get listDefinitions() {
      return this._listDefinitions;
    }
    get state() {
      return this._state;
    }
    StartProfiling() {
    }
    EndProfiling() {
    }
    constructor() {
      let e2;
      super(), this.inkVersionMinimumCompatible = 18, this.onError = null, this.onDidContinue = null, this.onMakeChoice = null, this.onEvaluateFunction = null, this.onCompleteEvaluateFunction = null, this.onChoosePathString = null, this.lastContentPathString = null, this._lastContentContainer = null, this.visitedContentPathsThisContinue = [], this._visitedPathsCountAtSnapshot = 0, this._lastContentContainerAtSnapshot = null, this._lastContentPathStringAtSnapshot = null, this._prevContainers = [], this.allowExternalFunctionFallbacks = false, this._pendingTagFlushOrigin = null, this._lastContinueEndedOnTagFlush = false, this._stitchExitTagFlushArmed = false, this._stitchExitTagFlushActive = false, this._listDefinitions = null, this._pendingAsyncCall = null, this._variableObservers = null, this._hasValidatedExternals = false, this._temporaryEvaluationContainer = null, this._asyncContinueActive = false, this._stateSnapshotAtLastNewline = null, this._sawLookaheadUnsafeFunctionAfterNewline = false, this._recursiveContinueCount = 0, this._asyncSaving = false, this._profiler = null;
      let n2 = null, i2 = null;
      if (arguments[0] instanceof k) e2 = arguments[0], void 0 !== arguments[1] && (n2 = arguments[1]), this._mainContentContainer = e2;
      else if ("string" == typeof arguments[0]) {
        let t5 = arguments[0];
        i2 = Zt.TextToDictionary(t5);
      } else i2 = arguments[0];
      if (null != n2 && (this._listDefinitions = new Kt(n2)), this._externals = /* @__PURE__ */ new Map(), this._asyncExternals = /* @__PURE__ */ new Map(), this._pendingAsyncCall = null, null !== i2) {
        let e3 = i2, n3 = e3.inkVersion;
        if (null == n3) throw new Error("ink version number not found. Are you sure it's a valid .ink.json file?");
        let r2 = parseInt(n3);
        if (r2 > t4.inkVersionCurrent) throw new Error("Version of ink used to build story was newer than the current version of the engine");
        if (r2 < this.inkVersionMinimumCompatible) throw new Error("Version of ink used to build story is too old to be loaded by this version of the engine");
        r2 != t4.inkVersionCurrent && console.warn(`WARNING: Version of ink ${t4.inkVersionCurrent} used to build story doesn't match current version of engine (${r2}). Non-critical, but recommend synchronising.`);
        let a2, o2 = e3.root;
        if (null == o2) throw new Error("Root node for ink not found. Are you sure it's a valid .ink.json file?");
        (a2 = e3.listDefs) && (this._listDefinitions = Ht.JTokenToListDefinitions(a2)), this._mainContentContainer = s(Ht.JTokenToRuntimeObject(o2), k), this.ResetState();
      }
    }
    ToJson(e2) {
      let n2 = false;
      if (e2 || (n2 = true, e2 = new Zt.Writer()), e2.WriteObjectStart(), e2.WriteIntProperty("inkVersion", t4.inkVersionCurrent), e2.WriteProperty("root", ((t5) => Ht.WriteRuntimeContainer(t5, this._mainContentContainer))), null != this._listDefinitions) {
        e2.WritePropertyStart("listDefs"), e2.WriteObjectStart();
        for (let t5 of this._listDefinitions.lists) {
          e2.WritePropertyStart(t5.name), e2.WriteObjectStart();
          for (let [n3, i2] of t5.items) {
            let t6 = b.fromSerializedKey(n3), r2 = i2;
            e2.WriteIntProperty(t6.itemName, r2);
          }
          e2.WriteObjectEnd(), e2.WritePropertyEnd();
        }
        e2.WriteObjectEnd(), e2.WritePropertyEnd();
      }
      if (e2.WriteObjectEnd(), n2) return e2.toString();
    }
    ResetState() {
      this.IfAsyncWeCant("ResetState"), this.lastContentPathString = null, this._lastContentContainer = null, this.visitedContentPathsThisContinue.length = 0, this._state = new te(this), this._state.variablesState.ObserveVariableChange(this.VariableStateDidChangeEvent.bind(this)), this.ResetGlobals();
    }
    ResetErrors() {
      if (null === this._state) return v("this._state");
      this._state.ResetErrors();
    }
    ResetCallstack() {
      if (this.IfAsyncWeCant("ResetCallstack"), null === this._state) return v("this._state");
      this._state.ForceEnd();
    }
    ResetGlobals() {
      if (this._mainContentContainer.namedContent.get("global decl")) {
        let t5 = this.state.currentPointer.copy();
        this.ChoosePath(new p("global decl"), false), this.ContinueInternal(), this.state.currentPointer = t5;
      }
      this.state.variablesState.SnapshotDefaultGlobals();
    }
    SwitchFlow(t5) {
      if (this.IfAsyncWeCant("switch flow"), this._asyncSaving) throw new Error("Story is already in background saving mode, can't switch flow to " + t5);
      this.state.SwitchFlow_Internal(t5);
    }
    RemoveFlow(t5) {
      this.state.RemoveFlow_Internal(t5);
    }
    SwitchToDefaultFlow() {
      this.state.SwitchToDefaultFlow_Internal();
    }
    Continue() {
      return this.ContinueAsync(0), this.currentText;
    }
    get canContinue() {
      return this.state.canContinue && !this._pendingAsyncCall;
    }
    get asyncContinueComplete() {
      return !this._asyncContinueActive;
    }
    ContinueAsync(t5) {
      this._hasValidatedExternals || this.ValidateExternalBindings(), this.ContinueInternal(t5);
    }
    ContinueInternal() {
      let t5 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : 0;
      null != this._profiler && this._profiler.PreContinue();
      let e2 = t5 > 0;
      if (this._recursiveContinueCount++, this._asyncContinueActive) this._asyncContinueActive && !e2 && (this._asyncContinueActive = false);
      else {
        if (this._asyncContinueActive = e2, !this.canContinue) throw new Error("Can't continue - should check canContinue before calling Continue");
        this._state.didSafeExit = false, this._state.ResetOutput(), this._pendingTagFlushOrigin = null, this._lastContinueEndedOnTagFlush = false, this._stitchExitTagFlushActive = this._stitchExitTagFlushArmed, this._stitchExitTagFlushArmed = false, 1 == this._recursiveContinueCount && this._state.variablesState.StartVariableObservation();
      }
      let n2 = new ee();
      n2.Start();
      let i2 = false;
      this._sawLookaheadUnsafeFunctionAfterNewline = false;
      do {
        try {
          i2 = this.ContinueSingleStep();
        } catch (t6) {
          if (!(t6 instanceof _)) throw t6;
          this.AddError(t6.message, void 0, t6.useEndLineNumber);
          break;
        }
        if (i2) break;
        if (this.CheckContentlessTagFlushAtKnotExit()) {
          this._lastContinueEndedOnTagFlush = true, i2 = true;
          break;
        }
        if (this._asyncContinueActive && n2.ElapsedMilliseconds > t5) break;
      } while (this.canContinue);
      n2.Stop();
      let r2 = null;
      if (!i2 && this.canContinue || (null !== this._stateSnapshotAtLastNewline && this.RestoreStateSnapshot(), this.canContinue || (this.state.callStack.canPopThread && this.AddError("Thread available to pop, threads should always be flat by the end of evaluation?"), 0 != this.state.generatedChoices.length || this.state.didSafeExit || null != this._temporaryEvaluationContainer || null != this._pendingAsyncCall || (this.state.callStack.CanPop(g.Tunnel) ? this.AddError("unexpectedly reached end of content. Do you need a '->->' to return from a tunnel?") : this.state.callStack.CanPop(g.Function) ? this.AddError("unexpectedly reached end of content. Do you need a '~ return'?") : this.state.callStack.canPop ? this.AddError("unexpectedly reached end of content for unknown reason. Please debug compiler!") : this.AddError("ran out of content. Do you need a '-> DONE' or '-> END'?"))), this.state.didSafeExit = false, this._sawLookaheadUnsafeFunctionAfterNewline = false, 1 == this._recursiveContinueCount && (r2 = this._state.variablesState.CompleteVariableObservation()), this._asyncContinueActive = false, null !== this.onDidContinue && this.onDidContinue()), this._recursiveContinueCount--, null != this._profiler && this._profiler.PostContinue(), this.state.hasError || this.state.hasWarning) {
        if (null === this.onError) {
          let t6 = new y();
          throw t6.Append("Ink had "), this.state.hasError && (t6.Append(`${this.state.currentErrors.length}`), t6.Append(1 == this.state.currentErrors.length ? " error" : " errors"), this.state.hasWarning && t6.Append(" and ")), this.state.hasWarning && (t6.Append(`${this.state.currentWarnings.length}`), t6.Append(1 == this.state.currentWarnings.length ? " warning" : " warnings"), this.state.hasWarning && t6.Append(" and ")), t6.Append(". It is strongly suggested that you assign an error handler to story.onError. The first issue was: "), t6.Append(this.state.hasError ? this.state.currentErrors[0] : this.state.currentWarnings[0]), new _(t6.toString());
        }
        if (this.state.hasError) for (let t6 of this.state.currentErrors) this.onError(t6, ne.Error);
        if (this.state.hasWarning) for (let t6 of this.state.currentWarnings) this.onError(t6, ne.Warning);
        this.ResetErrors();
      }
      null != r2 && Object.keys(r2).length > 0 && this._state.variablesState.NotifyObservers(r2);
    }
    ContinueSingleStep() {
      if (null != this._profiler && this._profiler.PreStep(), this.Step(), null != this._profiler && this._profiler.PostStep(), this.canContinue || this.state.callStack.elementIsEvaluateFromGame || this.TryFollowDefaultInvisibleChoice(), null != this._profiler && this._profiler.PreSnapshot(), !this.state.inStringEvaluation) {
        if (null !== this._stateSnapshotAtLastNewline) {
          if (null === this._stateSnapshotAtLastNewline.currentTags) return v("this._stateAtLastNewline.currentTags");
          if (null === this.state.currentTags) return v("this.state.currentTags");
          let e2 = this.CalculateNewlineOutputStateChange(this._stateSnapshotAtLastNewline.currentText, this.state.currentText, this._stateSnapshotAtLastNewline.currentTags.length, this.state.currentTags.length);
          if (e2 == t4.OutputStateChange.ExtendedBeyondNewline || this._sawLookaheadUnsafeFunctionAfterNewline) return this.RestoreStateSnapshot(), true;
          e2 == t4.OutputStateChange.NewlineRemoved && this.DiscardSnapshot();
        }
        this.state.outputStreamEndsInNewline && (this.canContinue ? null == this._stateSnapshotAtLastNewline && this.StateSnapshot() : this.DiscardSnapshot());
      }
      return null != this._profiler && this._profiler.PostSnapshot(), false;
    }
    CalculateNewlineOutputStateChange(e2, n2, i2, r2) {
      if (null === e2) return v("prevText");
      if (null === n2) return v("currText");
      let s2 = n2.length >= e2.length && e2.length > 0 && "\n" == n2.charAt(e2.length - 1);
      if ("..." === e2.trimEnd() && r2 > 0 && s2) return t4.OutputStateChange.ExtendedBeyondNewline;
      if (i2 == r2 && e2.length == n2.length && s2) return t4.OutputStateChange.NoChange;
      if (!s2) return t4.OutputStateChange.NewlineRemoved;
      if (r2 > i2) return t4.OutputStateChange.ExtendedBeyondNewline;
      for (let i3 = e2.length; i3 < n2.length; i3++) {
        let e3 = n2.charAt(i3);
        if (" " != e3 && "	" != e3) return t4.OutputStateChange.ExtendedBeyondNewline;
      }
      return t4.OutputStateChange.NoChange;
    }
    ContinueMaximally() {
      this.IfAsyncWeCant("ContinueMaximally");
      let t5 = new y();
      for (; this.canContinue; ) t5.Append(this.Continue());
      return t5.toString();
    }
    ContentAtPath(t5) {
      return this.mainContentContainer.ContentAtPath(t5);
    }
    KnotContainerWithName(t5) {
      let e2 = this.mainContentContainer.namedContent.get(t5);
      return e2 instanceof k ? e2 : null;
    }
    PointerAtPath(t5) {
      if (0 == t5.length) return K.Null;
      let e2 = new K(), n2 = t5.length, i2 = null;
      return null === t5.lastComponent ? v("path.lastComponent") : (t5.lastComponent.isIndex ? (n2 = t5.length - 1, i2 = this.mainContentContainer.ContentAtPath(t5, void 0, n2), e2.container = i2.container, e2.index = t5.lastComponent.index) : (i2 = this.mainContentContainer.ContentAtPath(t5), e2.container = i2.container, e2.index = -1), null == i2.obj || i2.obj == this.mainContentContainer && n2 > 0 ? this.Error("Failed to find content at path '" + t5 + "', and no approximation of it was possible.") : i2.approximate && this.Warning("Failed to find content at path '" + t5 + "', so it was approximated to: '" + i2.obj.path + "'."), e2);
    }
    StateSnapshot() {
      this._stateSnapshotAtLastNewline = this._state, this._state = this._state.CopyAndStartPatching(false), this._visitedPathsCountAtSnapshot = this.visitedContentPathsThisContinue.length, this._lastContentContainerAtSnapshot = this._lastContentContainer, this._lastContentPathStringAtSnapshot = this.lastContentPathString;
    }
    RestoreStateSnapshot() {
      null === this._stateSnapshotAtLastNewline && v("_stateSnapshotAtLastNewline"), this._stateSnapshotAtLastNewline.RestoreAfterPatch(), this._state = this._stateSnapshotAtLastNewline, this._stateSnapshotAtLastNewline = null, this.visitedContentPathsThisContinue.length = Math.min(this.visitedContentPathsThisContinue.length, this._visitedPathsCountAtSnapshot), this._lastContentContainer = this._lastContentContainerAtSnapshot, this.lastContentPathString = this._lastContentPathStringAtSnapshot, this._asyncSaving || this._state.ApplyAnyPatch();
    }
    DiscardSnapshot() {
      this._asyncSaving || this._state.ApplyAnyPatch(), this._stateSnapshotAtLastNewline = null;
    }
    CopyStateForBackgroundThreadSave() {
      if (this.IfAsyncWeCant("start saving on a background thread"), this._asyncSaving) throw new Error("Story is already in background saving mode, can't call CopyStateForBackgroundThreadSave again!");
      let t5 = this._state;
      return this._state = this._state.CopyAndStartPatching(true), this._asyncSaving = true, t5;
    }
    BackgroundSaveComplete() {
      null === this._stateSnapshotAtLastNewline && this._state.ApplyAnyPatch(), this._asyncSaving = false;
    }
    Step() {
      let e2 = true, n2 = this.state.currentPointer.copy();
      if (n2.isNull) return;
      let i2 = r(n2.Resolve(), k);
      for (; i2 && (this.VisitContainer(i2, true), 0 != i2.content.length); ) n2 = K.StartOf(i2), i2 = r(n2.Resolve(), k);
      this.state.currentPointer = n2.copy();
      const s2 = n2.container;
      null !== s2 && s2 !== this._lastContentContainer && (this._lastContentContainer = s2, null !== s2.path && (this.lastContentPathString = s2.path.toString(), this.visitedContentPathsThisContinue.length < t4.VISITED_CONTENT_PATHS_CAP && this.visitedContentPathsThisContinue.push(this.lastContentPathString))), null != this._profiler && this._profiler.Step(this.state.callStack);
      let a2 = n2.Resolve(), o2 = this.PerformLogicAndFlowControl(a2);
      if (this.state.currentPointer.isNull) return;
      o2 && (e2 = false);
      let l2 = r(a2, U);
      if (l2) {
        let t5 = this.ProcessChoice(l2);
        t5 && this.state.generatedChoices.push(t5), a2 = null, e2 = false;
      }
      if (a2 instanceof k && (e2 = false), e2) {
        let t5 = r(a2, F);
        if (t5 && -1 == t5.contextIndex) {
          let e3 = this.state.callStack.ContextForVariableNamed(t5.variableName);
          a2 = new F(t5.variableName, e3);
        }
        this.state.inExpressionEvaluation ? this.state.PushEvaluationStack(a2) : this.state.PushToOutputStream(a2);
      }
      this.NextContent();
      let h2 = r(a2, D);
      h2 && h2.commandType == D.CommandType.StartThread && this.state.callStack.PushThread();
    }
    VisitContainer(t5, e2) {
      t5.countingAtStartOnly && !e2 || (t5.visitsShouldBeCounted && this.state.IncrementVisitCountForContainer(t5), t5.turnIndexShouldBeCounted && this.state.RecordTurnIndexVisitToContainer(t5));
    }
    VisitChangedContainersDueToDivert() {
      let t5 = this.state.previousPointer.copy(), e2 = this.state.currentPointer.copy();
      if (e2.isNull || -1 == e2.index) return;
      if (this._prevContainers.length = 0, !t5.isNull) {
        let e3 = r(t5.Resolve(), k) || r(t5.container, k);
        for (; e3; ) this._prevContainers.push(e3), e3 = r(e3.parent, k);
      }
      let n2 = e2.Resolve();
      if (null == n2) return;
      let i2 = r(n2.parent, k), s2 = true;
      for (; i2 && (this._prevContainers.indexOf(i2) < 0 || i2.countingAtStartOnly); ) {
        let t6 = i2.content.length > 0 && n2 == i2.content[0] && s2;
        t6 || (s2 = false), this.VisitContainer(i2, t6), n2 = i2, i2 = r(i2.parent, k);
      }
    }
    PopChoiceStringAndTags(t5) {
      let e2 = s(this.state.PopEvaluationStack(), O);
      for (; this.state.evaluationStack.length > 0 && null != r(this.state.PeekEvaluationStack(), qt); ) {
        let e3 = r(this.state.PopEvaluationStack(), qt);
        e3 && t5.push(e3.text);
      }
      return e2.value;
    }
    ProcessChoice(t5) {
      let e2 = true;
      if (t5.hasCondition) {
        let t6 = this.state.PopEvaluationStack();
        this.IsTruthy(t6) || (e2 = false);
      }
      let n2 = "", i2 = "", r2 = [];
      if (t5.hasChoiceOnlyContent && (i2 = this.PopChoiceStringAndTags(r2) || ""), t5.hasStartContent && (n2 = this.PopChoiceStringAndTags(r2) || ""), t5.onceOnly) {
        this.state.VisitCountForContainer(t5.choiceTarget) > 0 && (e2 = false);
      }
      if (!e2) return null;
      let s2 = new Ut();
      return s2.targetPath = t5.pathOnChoice, s2.sourcePath = t5.path.toString(), s2.isInvisibleDefault = t5.isInvisibleDefault, s2.threadAtGeneration = this.state.callStack.ForkThread(), s2.tags = r2.reverse(), s2.text = (n2 + i2).replace(/^[ \t]+|[ \t]+$/g, ""), s2;
    }
    IsTruthy(t5) {
      if (t5 instanceof A) {
        let e2 = t5;
        if (e2 instanceof I) {
          let t6 = e2;
          return this.Error("Shouldn't use a divert target (to " + t6.targetPath + ") as a conditional value. Did you intend a function call 'likeThis()' or a read count check 'likeThis'? (no arrows)"), false;
        }
        return e2.isTruthy;
      }
      return false;
    }
    PerformLogicAndFlowControl(t5) {
      if (null == t5) return false;
      if (t5 instanceof H) {
        let e2 = t5;
        if (e2.isConditional) {
          let t6 = this.state.PopEvaluationStack();
          if (!this.IsTruthy(t6)) return true;
        }
        if (e2.hasVariableTarget) {
          let t6 = e2.variableDivertName, n2 = this.state.variablesState.GetVariableWithName(t6);
          if (null == n2) this.Error("Tried to divert using a target from a variable that could not be found (" + t6 + ")");
          else if (!(n2 instanceof I)) {
            let e3 = r(n2, P), i3 = "Tried to divert to a target from a variable, but the variable (" + t6 + ") didn't contain a divert target, it ";
            e3 instanceof P && 0 == e3.value ? i3 += "was empty/null (the value 0)." : i3 += "contained '" + n2 + "'.", this.Error(i3);
          }
          let i2 = s(n2, I);
          this.state.divertedPointer = this.PointerAtPath(i2.targetPath);
        } else {
          if (e2.isExternal) return this.CallExternalFunction(e2.targetPathString, e2.externalArgs), true;
          this.state.divertedPointer = e2.targetPointer.copy();
        }
        return e2.pushesToStack && this.state.callStack.Push(e2.stackPushType, void 0, this.state.outputStream.length), this.state.divertedPointer.isNull && !e2.isExternal && (e2 && e2.debugMetadata && null != e2.debugMetadata.sourceName ? this.Error("Divert target doesn't exist: " + e2.debugMetadata.sourceName) : this.Error("Divert resolution failed: " + e2)), true;
      }
      if (t5 instanceof D) {
        let e2 = t5;
        switch (e2.commandType) {
          case D.CommandType.EvalStart:
            this.Assert(false === this.state.inExpressionEvaluation, "Already in expression evaluation?"), this.state.inExpressionEvaluation = true;
            break;
          case D.CommandType.EvalEnd:
            this.Assert(true === this.state.inExpressionEvaluation, "Not in expression evaluation mode"), this.state.inExpressionEvaluation = false;
            break;
          case D.CommandType.EvalOutput:
            if (this.state.evaluationStack.length > 0) {
              let t7 = this.state.PopEvaluationStack();
              if (!(t7 instanceof V)) {
                let e3 = new O(t7.toString());
                this.state.PushToOutputStream(e3);
              }
            }
            break;
          case D.CommandType.NoOp:
            break;
          case D.CommandType.Duplicate:
            this.state.PushEvaluationStack(this.state.PeekEvaluationStack());
            break;
          case D.CommandType.PopEvaluatedValue:
            this.state.PopEvaluationStack();
            break;
          case D.CommandType.PopFunction:
          case D.CommandType.PopTunnel:
            let t6 = e2.commandType == D.CommandType.PopFunction ? g.Function : g.Tunnel, n2 = null;
            if (t6 == g.Tunnel) {
              let t7 = this.state.PopEvaluationStack();
              n2 = r(t7, I), null === n2 && this.Assert(t7 instanceof V, "Expected void if ->-> doesn't override target");
            }
            if (this.state.TryExitFunctionEvaluationFromGame()) break;
            if (this.state.callStack.currentElement.type == t6 && this.state.callStack.canPop) this.state.PopCallStack(), n2 && (this.state.divertedPointer = this.PointerAtPath(n2.targetPath));
            else {
              let e3 = /* @__PURE__ */ new Map();
              e3.set(g.Function, "function return statement (~ return)"), e3.set(g.Tunnel, "tunnel onwards statement (->->)");
              let n3 = e3.get(this.state.callStack.currentElement.type);
              this.state.callStack.canPop || (n3 = "end of flow (-> END or choice)");
              let i3 = "Found " + e3.get(t6) + ", when expected " + n3;
              this.Error(i3);
            }
            break;
          case D.CommandType.BeginString:
            this.state.PushToOutputStream(e2), this.Assert(true === this.state.inExpressionEvaluation, "Expected to be in an expression when evaluating a string"), this.state.inExpressionEvaluation = false;
            break;
          case D.CommandType.BeginTag:
            this.state.PushToOutputStream(e2);
            break;
          case D.CommandType.EndTag:
            if (this.state.inStringEvaluation) {
              let t7 = [], e3 = 0;
              for (let n4 = this.state.outputStream.length - 1; n4 >= 0; --n4) {
                let i4 = this.state.outputStream[n4];
                e3++;
                let s2 = r(i4, D);
                if (null != s2) {
                  if (s2.commandType == D.CommandType.BeginTag) break;
                  this.Error("Unexpected ControlCommand while extracting tag from choice");
                  break;
                }
                i4 instanceof O && t7.push(i4);
              }
              this.state.PopFromOutputStream(e3);
              let n3 = new y();
              for (let e4 of t7.reverse()) n3.Append(e4.toString());
              let i3 = new qt(this.state.CleanOutputWhitespace(n3.toString()));
              this.state.PushEvaluationStack(i3);
            } else this.state.PushToOutputStream(e2);
            break;
          case D.CommandType.EndString: {
            let t7 = [], e3 = [], n3 = 0;
            for (let i4 = this.state.outputStream.length - 1; i4 >= 0; --i4) {
              let s2 = this.state.outputStream[i4];
              n3++;
              let a3 = r(s2, D);
              if (a3 && a3.commandType == D.CommandType.BeginString) break;
              s2 instanceof qt && e3.push(s2), s2 instanceof O && t7.push(s2);
            }
            this.state.PopFromOutputStream(n3);
            for (let t8 of e3) this.state.PushToOutputStream(t8);
            t7 = t7.reverse();
            let i3 = new y();
            for (let e4 of t7) i3.Append(e4.toString());
            this.state.inExpressionEvaluation = true, this.state.PushEvaluationStack(new O(i3.toString()));
            break;
          }
          case D.CommandType.ChoiceCount:
            let i2 = this.state.generatedChoices.length;
            this.state.PushEvaluationStack(new P(i2));
            break;
          case D.CommandType.Turns:
            this.state.PushEvaluationStack(new P(this.state.currentTurnIndex + 1));
            break;
          case D.CommandType.TurnsSince:
          case D.CommandType.ReadCount:
            let a2 = this.state.PopEvaluationStack();
            if (!(a2 instanceof I)) {
              let t7 = "";
              a2 instanceof P && (t7 = ". Did you accidentally pass a read count ('knot_name') instead of a target ('-> knot_name')?"), this.Error("TURNS_SINCE / READ_COUNT expected a divert target (knot, stitch, label name), but saw " + a2 + t7);
              break;
            }
            let o2, l2 = s(a2, I), h2 = r(this.ContentAtPath(l2.targetPath).correctObj, k);
            null != h2 ? o2 = e2.commandType == D.CommandType.TurnsSince ? this.state.TurnsSinceForContainer(h2) : this.state.VisitCountForContainer(h2) : (o2 = e2.commandType == D.CommandType.TurnsSince ? -1 : 0, this.Warning("Failed to find container for " + e2.toString() + " lookup at " + l2.targetPath.toString())), this.state.PushEvaluationStack(new P(o2));
            break;
          case D.CommandType.Random: {
            let t7 = r(this.state.PopEvaluationStack(), P), e3 = r(this.state.PopEvaluationStack(), P);
            if (null == e3 || e3 instanceof P == false) return this.Error("Invalid value for minimum parameter of RANDOM(min, max)");
            if (null == t7 || t7 instanceof P == false) return this.Error("Invalid value for maximum parameter of RANDOM(min, max)");
            if (null === t7.value) return v("maxInt.value");
            if (null === e3.value) return v("minInt.value");
            let n3 = t7.value - e3.value + 1;
            (!isFinite(n3) || n3 > Number.MAX_SAFE_INTEGER) && (n3 = Number.MAX_SAFE_INTEGER, this.Error("RANDOM was called with a range that exceeds the size that ink numbers can use.")), n3 <= 0 && this.Error("RANDOM was called with minimum as " + e3.value + " and maximum as " + t7.value + ". The maximum must be larger");
            let i3 = this.state.storySeed + this.state.previousRandom, s2 = new Xt(i3).next(), a3 = s2 % n3 + e3.value;
            this.state.PushEvaluationStack(new P(a3)), this.state.previousRandom = s2;
            break;
          }
          case D.CommandType.SeedRandom:
            let u2 = r(this.state.PopEvaluationStack(), P);
            if (null == u2 || u2 instanceof P == false) return this.Error("Invalid value passed to SEED_RANDOM");
            if (null === u2.value) return v("minInt.value");
            this.state.storySeed = u2.value, this.state.previousRandom = 0, this.state.PushEvaluationStack(new V());
            break;
          case D.CommandType.VisitIndex:
            let c2 = this.state.VisitCountForContainer(this.state.currentPointer.container) - 1;
            this.state.PushEvaluationStack(new P(c2));
            break;
          case D.CommandType.SequenceShuffleIndex:
            let d2 = this.NextSequenceShuffleIndex();
            this.state.PushEvaluationStack(new P(d2));
            break;
          case D.CommandType.StartThread:
            break;
          case D.CommandType.Done:
            this.state.callStack.canPopThread ? this.state.callStack.PopThread() : (this.state.didSafeExit = true, this.state.currentPointer = K.Null);
            break;
          case D.CommandType.End:
            this.state.ForceEnd();
            break;
          case D.CommandType.ListFromInt:
            let p2 = r(this.state.PopEvaluationStack(), P), m2 = s(this.state.PopEvaluationStack(), O);
            if (null === p2) throw new _("Passed non-integer when creating a list element from a numerical value.");
            let f2 = null;
            if (null === this.listDefinitions) return v("this.listDefinitions");
            let C2 = this.listDefinitions.TryListGetDefinition(m2.value, null);
            if (!C2.exists) throw new _("Failed to find LIST called " + m2.value);
            {
              if (null === p2.value) return v("minInt.value");
              let t7 = C2.result.TryGetItemWithValue(p2.value, b.Null);
              t7.exists && (f2 = new W(t7.result, p2.value));
            }
            null == f2 && (f2 = new W()), this.state.PushEvaluationStack(f2);
            break;
          case D.CommandType.ListRange:
            let S2 = r(this.state.PopEvaluationStack(), A), E2 = r(this.state.PopEvaluationStack(), A), T2 = r(this.state.PopEvaluationStack(), W);
            if (null === T2 || null === E2 || null === S2) throw new _("Expected list, minimum and maximum for LIST_RANGE");
            if (null === T2.value) return v("targetList.value");
            let x2 = T2.value.ListWithSubRange(E2.valueObject, S2.valueObject);
            this.state.PushEvaluationStack(new W(x2));
            break;
          case D.CommandType.ListRandom: {
            let t7 = this.state.PopEvaluationStack();
            if (null === t7) throw new _("Expected list for LIST_RANDOM");
            let e3 = t7.value, n3 = null;
            if (null === e3) throw v("list");
            if (0 == e3.Count) n3 = new w();
            else {
              let t8 = this.state.storySeed + this.state.previousRandom, i3 = new Xt(t8).next(), r2 = i3 % e3.Count, s2 = e3.entries();
              for (let t9 = 0; t9 <= r2 - 1; t9++) s2.next();
              let a3 = s2.next().value, o3 = { Key: b.fromSerializedKey(a3[0]), Value: a3[1] };
              if (null === o3.Key.originName) return v("randomItem.Key.originName");
              n3 = new w(o3.Key.originName, this), n3.Add(o3.Key, o3.Value), this.state.previousRandom = i3;
            }
            this.state.PushEvaluationStack(new W(n3));
            break;
          }
          default:
            this.Error("unhandled ControlCommand: " + e2);
        }
        return true;
      }
      if (t5 instanceof z) {
        let e2 = t5, n2 = this.state.PopEvaluationStack();
        return this.state.variablesState.Assign(e2, n2), true;
      }
      if (t5 instanceof pt) {
        let e2 = t5, n2 = null;
        if (null != e2.pathForCount) {
          let t6 = e2.containerForCount, i2 = this.state.VisitCountForContainer(t6);
          n2 = new P(i2);
        } else n2 = this.state.variablesState.GetVariableWithName(e2.name), null == n2 && (this.Warning("Variable not found: '" + e2.name + "'. Using default value of 0 (false). This can happen with temporary variables if the declaration hasn't yet been hit. Globals are always given a default value on load if a value doesn't exist in the save state."), n2 = new P(0));
        return this.state.PushEvaluationStack(n2), true;
      }
      if (t5 instanceof j) {
        let e2 = t5, n2 = this.state.PopEvaluationStack(e2.numberOfParameters), i2 = e2.Call(n2);
        return this.state.PushEvaluationStack(i2), true;
      }
      return false;
    }
    ChoosePathString(t5) {
      let e2 = !(arguments.length > 1 && void 0 !== arguments[1]) || arguments[1], n2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : [];
      if (this.IfAsyncWeCant("call ChoosePathString right now"), null !== this.onChoosePathString && this.onChoosePathString(t5, n2), e2) this.ResetCallstack();
      else if (this.state.callStack.currentElement.type == g.Function) {
        let e3 = "", n3 = this.state.callStack.currentElement.currentPointer.container;
        throw null != n3 && (e3 = "(" + n3.path.toString() + ") "), new Error("Story was running a function " + e3 + "when you called ChoosePathString(" + t5 + ") - this is almost certainly not not what you want! Full stack trace: \n" + this.state.callStack.callStackTrace);
      }
      this.state.PassArgumentsToEvaluationStack(n2), this.ChoosePath(new p(t5));
    }
    IfAsyncWeCant(t5) {
      if (this._asyncContinueActive) throw new Error("Can't " + t5 + ". Story is in the middle of a ContinueAsync(). Make more ContinueAsync() calls or a single Continue() call beforehand.");
    }
    ChoosePath(t5) {
      let e2 = !(arguments.length > 1 && void 0 !== arguments[1]) || arguments[1];
      this.state.SetChosenPath(t5, e2), this.VisitChangedContainersDueToDivert();
    }
    ChooseChoiceIndex(t5) {
      let e2 = this.currentChoices;
      this.Assert(t5 >= 0 && t5 < e2.length, "choice out of range");
      let n2 = e2[t5];
      return null !== this.onMakeChoice && this.onMakeChoice(n2), null === n2.threadAtGeneration ? v("choiceToChoose.threadAtGeneration") : null === n2.targetPath ? v("choiceToChoose.targetPath") : (this.state.callStack.currentThread = n2.threadAtGeneration, void this.ChoosePath(n2.targetPath));
    }
    HasFunction(t5) {
      try {
        return null != this.KnotContainerWithName(t5);
      } catch (t6) {
        return false;
      }
    }
    EvaluateFunction(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : [], n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      if (null !== this.onEvaluateFunction && this.onEvaluateFunction(t5, e2), this.IfAsyncWeCant("evaluate a function"), null == t5) throw new Error("Function is null");
      if ("" == t5 || "" == t5.trim()) throw new Error("Function is empty or white space.");
      let i2 = this.KnotContainerWithName(t5);
      if (null == i2) throw new Error("Function doesn't exist: '" + t5 + "'");
      let r2 = [];
      r2.push(...this.state.outputStream), this._state.ResetOutput(), this.state.StartFunctionEvaluationFromGame(i2, e2);
      let s2 = new y();
      for (; this.canContinue; ) s2.Append(this.Continue());
      let a2 = s2.toString();
      this._state.ResetOutput(r2);
      let o2 = this.state.CompleteFunctionEvaluationFromGame();
      return null != this.onCompleteEvaluateFunction && this.onCompleteEvaluateFunction(t5, e2, a2, o2), n2 ? { returned: o2, output: a2 } : o2;
    }
    EvaluateExpression(t5) {
      let e2 = this.state.callStack.elements.length;
      this.state.callStack.Push(g.Tunnel), this._temporaryEvaluationContainer = t5, this.state.GoToStart();
      let n2 = this.state.evaluationStack.length;
      return this.Continue(), this._temporaryEvaluationContainer = null, this.state.callStack.elements.length > e2 && this.state.PopCallStack(), this.state.evaluationStack.length > n2 ? this.state.PopEvaluationStack() : null;
    }
    CallExternalFunction(t5, e2) {
      if (null === t5) return v("funcName");
      let n2 = this._asyncExternals.get(t5);
      if (n2) {
        let i3 = [];
        for (let t6 = 0; t6 < e2; ++t6) {
          let t7 = s(this.state.PopEvaluationStack(), A);
          i3.push(t7.valueObject);
        }
        return i3.reverse(), void (this._pendingAsyncCall = { funcName: t5, args: i3, funcDef: n2 });
      }
      let i2 = this._externals.get(t5), r2 = null, a2 = void 0 !== i2;
      if (a2 && !i2.lookAheadSafe && this._state.inStringEvaluation && this.Error("External function " + t5 + ` could not be called because 1) it wasn't marked as lookaheadSafe when BindExternalFunction was called and 2) the story is in the middle of string generation, either because choice text is being generated, or because you have ink like "hello {func()}". You can work around this by generating the result of your function into a temporary variable before the string or choice gets generated: ~ temp x = ` + t5 + "()"), a2 && !i2.lookAheadSafe && null !== this._stateSnapshotAtLastNewline) return void (this._sawLookaheadUnsafeFunctionAfterNewline = true);
      if (!a2) {
        if (this.allowExternalFunctionFallbacks) return r2 = this.KnotContainerWithName(t5), this.Assert(null !== r2, "Trying to call EXTERNAL function '" + t5 + "' which has not been bound, and fallback ink function could not be found."), this.state.callStack.Push(g.Function, void 0, this.state.outputStream.length), void (this.state.divertedPointer = K.StartOf(r2));
        this.Assert(false, "Trying to call EXTERNAL function '" + t5 + "' which has not been bound (and ink fallbacks disabled).");
      }
      let o2 = [];
      for (let t6 = 0; t6 < e2; ++t6) {
        let t7 = s(this.state.PopEvaluationStack(), A).valueObject;
        o2.push(t7);
      }
      o2.reverse();
      let l2 = i2.function(o2), h2 = null;
      null != l2 ? (h2 = A.Create(l2), this.Assert(null !== h2, "Could not create ink value from returned object of type " + typeof l2)) : h2 = new V(), this.state.PushEvaluationStack(h2);
    }
    BindExternalFunctionGeneral(t5, e2) {
      let n2 = !(arguments.length > 2 && void 0 !== arguments[2]) || arguments[2];
      this.IfAsyncWeCant("bind an external function"), this.Assert(!this._externals.has(t5), "Function '" + t5 + "' has already been bound."), this._externals.set(t5, { function: e2, lookAheadSafe: n2 });
    }
    TryCoerce(t5) {
      return t5;
    }
    BindExternalFunction(t5, e2) {
      let n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      this.Assert(null != e2, "Can't bind a null function"), this.BindExternalFunctionGeneral(t5, ((t6) => {
        this.Assert(t6.length >= e2.length, "External function expected " + e2.length + " arguments");
        let n3 = [];
        for (let e3 = 0, i2 = t6.length; e3 < i2; e3++) n3[e3] = this.TryCoerce(t6[e3]);
        return e2.apply(null, n3);
      }), n2);
    }
    UnbindExternalFunction(t5) {
      this.IfAsyncWeCant("unbind an external a function"), this.Assert(this._externals.has(t5), "Function '" + t5 + "' has not been bound."), this._externals.delete(t5);
    }
    BindExternalFunctionAsync(t5, e2) {
      let n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2];
      this.Assert(null != e2, "Can't bind a null function"), this._asyncExternals.set(t5, { function: e2, lookAheadSafe: n2 });
    }
    get isPausedOnAsyncFunction() {
      return null !== this._pendingAsyncCall;
    }
    get pendingAsyncFunctionName() {
      var t5, e2;
      return null !== (e2 = null === (t5 = this._pendingAsyncCall) || void 0 === t5 ? void 0 : t5.funcName) && void 0 !== e2 ? e2 : null;
    }
    get pendingAsyncFunctionArgs() {
      var t5, e2;
      return null !== (e2 = null === (t5 = this._pendingAsyncCall) || void 0 === t5 ? void 0 : t5.args) && void 0 !== e2 ? e2 : null;
    }
    ResumeFromAsyncFunction(t5) {
      if (!this._pendingAsyncCall) throw new Error("No async function call pending");
      let e2 = null;
      null != t5 ? (e2 = A.Create(t5), this.Assert(null !== e2, "Could not create ink value from returned object of type " + typeof t5)) : e2 = new V(), this.state.PushEvaluationStack(e2), this._pendingAsyncCall = null;
    }
    get lastContinueEndedOnTagFlush() {
      return this._lastContinueEndedOnTagFlush;
    }
    ArmStitchExitTagFlush() {
      this._stitchExitTagFlushArmed = true;
    }
    static NamedStitchOf(t5) {
      if (!t5) return null;
      const e2 = t5.split(".")[1];
      return e2 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e2) ? e2 : null;
    }
    CheckContentlessTagFlushAtKnotExit() {
      if (this.state.inStringEvaluation) return false;
      if (null !== this._pendingAsyncCall) return false;
      const e2 = this.state.currentText;
      if (null !== e2 && e2.trim().length > 0) return this._pendingTagFlushOrigin = null, false;
      const n2 = this.state.currentTags;
      if (null === n2 || 0 === n2.length) return this._pendingTagFlushOrigin = null, false;
      const i2 = this.state.currentPathString, r2 = i2 ? i2.split(".")[0] : null, s2 = this.state.callStack.elements.length, a2 = t4.NamedStitchOf(i2);
      return null === this._pendingTagFlushOrigin ? (this._pendingTagFlushOrigin = { knot: r2, stitch: a2, stackHeight: s2 }, false) : null !== r2 && null !== this._pendingTagFlushOrigin.knot && r2 !== this._pendingTagFlushOrigin.knot && s2 <= this._pendingTagFlushOrigin.stackHeight ? (this._pendingTagFlushOrigin = null, true) : !!(this._stitchExitTagFlushActive && null !== r2 && r2 === this._pendingTagFlushOrigin.knot && null !== this._pendingTagFlushOrigin.stitch && a2 !== this._pendingTagFlushOrigin.stitch && s2 <= this._pendingTagFlushOrigin.stackHeight) && (this._pendingTagFlushOrigin = null, this._stitchExitTagFlushActive = false, true);
    }
    ValidateExternalBindings() {
      let t5 = null, e2 = null, n2 = arguments[1] || /* @__PURE__ */ new Set();
      if (arguments[0] instanceof k && (t5 = arguments[0]), arguments[0] instanceof S && (e2 = arguments[0]), null === t5 && null === e2) if (this.ValidateExternalBindings(this._mainContentContainer, n2), this._hasValidatedExternals = true, 0 == n2.size) this._hasValidatedExternals = true;
      else {
        let t6 = "Error: Missing function binding for external";
        t6 += n2.size > 1 ? "s" : "", t6 += ": '", t6 += Array.from(n2).join("', '"), t6 += "' ", t6 += this.allowExternalFunctionFallbacks ? ", and no fallback ink function found." : " (ink fallbacks disabled)", this.Error(t6);
      }
      else if (null != t5) {
        for (let e3 of t5.content) {
          null != e3 && e3.hasValidName || this.ValidateExternalBindings(e3, n2);
        }
        for (let [, e3] of t5.namedContent) this.ValidateExternalBindings(r(e3, S), n2);
      } else if (null != e2) {
        let t6 = r(e2, H);
        if (t6 && t6.isExternal) {
          let e3 = t6.targetPathString;
          if (null === e3) return v("name");
          if (!this._externals.has(e3) && !this._asyncExternals.has(e3)) if (this.allowExternalFunctionFallbacks) {
            this.mainContentContainer.namedContent.has(e3) || n2.add(e3);
          } else n2.add(e3);
        }
      }
    }
    ObserveVariable(t5, e2) {
      if (this.IfAsyncWeCant("observe a new variable"), null === this._variableObservers && (this._variableObservers = /* @__PURE__ */ new Map()), !this.state.variablesState.GlobalVariableExistsWithName(t5)) throw new Error("Cannot observe variable '" + t5 + "' because it wasn't declared in the ink story.");
      this._variableObservers.has(t5) ? this._variableObservers.get(t5).push(e2) : this._variableObservers.set(t5, [e2]);
    }
    ObserveVariables(t5, e2) {
      for (let n2 = 0, i2 = t5.length; n2 < i2; n2++) this.ObserveVariable(t5[n2], e2[n2]);
    }
    RemoveVariableObserver(t5, e2) {
      if (this.IfAsyncWeCant("remove a variable observer"), null !== this._variableObservers) {
        if (null != e2) {
          if (this._variableObservers.has(e2)) if (null != t5) {
            let n2 = this._variableObservers.get(e2);
            null != n2 && (n2.splice(n2.indexOf(t5), 1), 0 === n2.length && this._variableObservers.delete(e2));
          } else this._variableObservers.delete(e2);
        } else if (null != t5) {
          let e3 = this._variableObservers.keys();
          for (let n2 of e3) {
            let e4 = this._variableObservers.get(n2);
            null != e4 && (e4.splice(e4.indexOf(t5), 1), 0 === e4.length && this._variableObservers.delete(n2));
          }
        }
      }
    }
    VariableStateDidChangeEvent(t5, e2) {
      if (null === this._variableObservers) return;
      let n2 = this._variableObservers.get(t5);
      if (void 0 !== n2) {
        if (!(e2 instanceof A)) throw new Error("Tried to get the value of a variable that isn't a standard type");
        let i2 = s(e2, A);
        for (let e3 of n2) e3(t5, i2.valueObject);
      }
    }
    get globalTags() {
      return this.TagsAtStartOfFlowContainerWithPathString("");
    }
    TagsForContentAtPath(t5) {
      return this.TagsAtStartOfFlowContainerWithPathString(t5);
    }
    TagsAtStartOfFlowContainerWithPathString(t5) {
      let e2 = new p(t5), n2 = this.ContentAtPath(e2).container;
      if (null === n2) return v("flowContainer");
      for (; ; ) {
        let t6 = n2.content[0];
        if (!(t6 instanceof k)) break;
        n2 = t6;
      }
      let i2 = false, s2 = null;
      for (let t6 of n2.content) {
        let e3 = r(t6, D);
        if (null != e3) e3.commandType == D.CommandType.BeginTag ? i2 = true : e3.commandType == D.CommandType.EndTag && (i2 = false);
        else {
          if (!i2) break;
          {
            let e4 = r(t6, O);
            null !== e4 ? (null === s2 && (s2 = []), null !== e4.value && s2.push(e4.value)) : this.Error("Tag contained non-text content. Only plain text is allowed when using globalTags or TagsAtContentPath. If you want to evaluate dynamic content, you need to use story.Continue().");
          }
        }
      }
      return s2;
    }
    BuildStringOfHierarchy() {
      let t5 = new y();
      return this.mainContentContainer.BuildStringOfHierarchy(t5, 0, this.state.currentPointer.Resolve()), t5.toString();
    }
    BuildStringOfContainer(t5) {
      let e2 = new y();
      return t5.BuildStringOfHierarchy(e2, 0, this.state.currentPointer.Resolve()), e2.toString();
    }
    NextContent() {
      if (this.state.previousPointer = this.state.currentPointer.copy(), !this.state.divertedPointer.isNull && (this.state.currentPointer = this.state.divertedPointer.copy(), this.state.divertedPointer = K.Null, this.VisitChangedContainersDueToDivert(), !this.state.currentPointer.isNull)) return;
      if (!this.IncrementContentPointer()) {
        let t5 = false;
        this.state.callStack.CanPop(g.Function) ? (this.state.PopCallStack(g.Function), this.state.inExpressionEvaluation && this.state.PushEvaluationStack(new V()), t5 = true) : this.state.callStack.canPopThread ? (this.state.callStack.PopThread(), t5 = true) : this.state.TryExitFunctionEvaluationFromGame(), t5 && !this.state.currentPointer.isNull && this.NextContent();
      }
    }
    IncrementContentPointer() {
      let t5 = true, e2 = this.state.callStack.currentElement.currentPointer.copy();
      if (e2.index++, null === e2.container) return v("pointer.container");
      for (; e2.index >= e2.container.content.length; ) {
        t5 = false;
        let n2 = r(e2.container.parent, k);
        if (n2 instanceof k == false) break;
        let i2 = n2.content.indexOf(e2.container);
        if (-1 == i2) break;
        if (e2 = new K(n2, i2), e2.index++, t5 = true, null === e2.container) return v("pointer.container");
      }
      return t5 || (e2 = K.Null), this.state.callStack.currentElement.currentPointer = e2.copy(), t5;
    }
    TryFollowDefaultInvisibleChoice() {
      let t5 = this._state.currentChoices, e2 = t5.filter(((t6) => t6.isInvisibleDefault));
      if (0 == e2.length || t5.length > e2.length) return false;
      let n2 = e2[0];
      return null === n2.targetPath ? v("choice.targetPath") : null === n2.threadAtGeneration ? v("choice.threadAtGeneration") : (this.state.callStack.currentThread = n2.threadAtGeneration, null !== this._stateSnapshotAtLastNewline && (this.state.callStack.currentThread = this.state.callStack.ForkThread()), this.ChoosePath(n2.targetPath, false), true);
    }
    NextSequenceShuffleIndex() {
      let t5 = r(this.state.PopEvaluationStack(), P);
      if (!(t5 instanceof P)) return this.Error("expected number of elements in sequence for shuffle index"), 0;
      let e2 = this.state.currentPointer.container;
      if (null === e2) return v("seqContainer");
      if (null === t5.value) return v("numElementsIntVal.value");
      let n2 = t5.value, i2 = s(this.state.PopEvaluationStack(), P).value;
      if (null === i2) return v("seqCount");
      let a2 = i2 / n2, o2 = i2 % n2, l2 = e2.path.toString(), h2 = 0;
      for (let t6 = 0, e3 = l2.length; t6 < e3; t6++) h2 += l2.charCodeAt(t6) || 0;
      let u2 = h2 + a2 + this.state.storySeed, c2 = new Xt(Math.floor(u2)), d2 = [];
      for (let t6 = 0; t6 < n2; ++t6) d2.push(t6);
      for (let t6 = 0; t6 <= o2; ++t6) {
        let e3 = c2.next() % d2.length, n3 = d2[e3];
        if (d2.splice(e3, 1), t6 == o2) return n3;
      }
      throw new Error("Should never reach here");
    }
    Error(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] && arguments[1], n2 = new _(t5);
      throw n2.useEndLineNumber = e2, n2;
    }
    Warning(t5) {
      this.AddError(t5, true);
    }
    AddError(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] && arguments[1], n2 = arguments.length > 2 && void 0 !== arguments[2] && arguments[2], i2 = this.currentDebugMetadata, r2 = e2 ? "WARNING" : "ERROR";
      if (null != i2) {
        let e3 = n2 ? i2.endLineNumber : i2.startLineNumber;
        t5 = "RUNTIME " + r2 + ": '" + i2.fileName + "' line " + e3 + ": " + t5;
      } else t5 = this.state.currentPointer.isNull ? "RUNTIME " + r2 + ": " + t5 : "RUNTIME " + r2 + ": (" + this.state.currentPointer + "): " + t5;
      this.state.AddError(t5, e2), e2 || this.state.ForceEnd();
    }
    Assert(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null;
      if (0 == t5) throw null == e2 && (e2 = "Story assert"), new Error(e2 + " " + this.currentDebugMetadata);
    }
    get currentDebugMetadata() {
      let t5, e2 = this.state.currentPointer;
      if (!e2.isNull && null !== e2.Resolve() && (t5 = e2.Resolve().debugMetadata, null !== t5)) return t5;
      for (let n2 = this.state.callStack.elements.length - 1; n2 >= 0; --n2) if (e2 = this.state.callStack.elements[n2].currentPointer, !e2.isNull && null !== e2.Resolve() && (t5 = e2.Resolve().debugMetadata, null !== t5)) return t5;
      for (let e3 = this.state.outputStream.length - 1; e3 >= 0; --e3) {
        if (t5 = this.state.outputStream[e3].debugMetadata, null !== t5) return t5;
      }
      return null;
    }
    get mainContentContainer() {
      return this._temporaryEvaluationContainer ? this._temporaryEvaluationContainer : this._mainContentContainer;
    }
  };
  ie.inkVersionCurrent = 21, ie.VISITED_CONTENT_PATHS_CAP = 1e3, (function(t5) {
    var e2;
    (e2 = t5.OutputStateChange || (t5.OutputStateChange = {}))[e2.NoChange = 0] = "NoChange", e2[e2.ExtendedBeyondNewline = 1] = "ExtendedBeyondNewline", e2[e2.NewlineRemoved = 2] = "NewlineRemoved";
  })(ie || (ie = {}));
  var re = class _re extends ct {
    get flowLevel() {
      return st.Story;
    }
    get hadError() {
      return this._hadError;
    }
    get hadWarning() {
      return this._hadWarning;
    }
    constructor(t5) {
      var e2;
      super(null, t5, null, false, arguments.length > 1 && void 0 !== arguments[1] && arguments[1]), e2 = this, this._errorHandler = null, this._hadError = false, this._hadWarning = false, this._dontFlattenContainers = /* @__PURE__ */ new Set(), this._listDefs = /* @__PURE__ */ new Map(), this.constants = /* @__PURE__ */ new Map(), this.externals = /* @__PURE__ */ new Map(), this.countAllVisits = false, this.ExportRuntime = function() {
        let t6 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : null;
        var n2, i2;
        e2._errorHandler = t6, e2.constants = /* @__PURE__ */ new Map();
        for (const t7 of e2.FindAll(rt)()) {
          const n3 = e2.constants.get(t7.constantName);
          if (n3 && !n3.Equals(t7.expression)) {
            const i3 = `CONST '${t7.constantName}' has been redefined with a different value. Multiple definitions of the same CONST are valid so long as they contain the same value. Initial definition was on ${n3.debugMetadata}.`;
            e2.Error(i3, t7, false);
          }
          e2.constants.set(t7.constantName, t7.expression);
        }
        e2._listDefs = /* @__PURE__ */ new Map();
        for (const t7 of e2.FindAll(Tt)()) (null === (n2 = t7.identifier) || void 0 === n2 ? void 0 : n2.name) && e2._listDefs.set(null === (i2 = t7.identifier) || void 0 === i2 ? void 0 : i2.name, t7);
        e2.externals = /* @__PURE__ */ new Map(), e2.ResolveWeavePointNaming();
        const r2 = e2.runtimeObject, s2 = new k();
        s2.AddContent(D.EvalStart());
        const a2 = [];
        for (const [t7, n3] of e2.variableDeclarations) if (n3.isGlobalDeclaration) {
          if (n3.listDefinition) e2._listDefs.set(t7, n3.listDefinition), s2.AddContent(n3.listDefinition.runtimeObject), a2.push(n3.listDefinition.runtimeListDefinition);
          else {
            if (!n3.expression) throw new Error();
            n3.expression.GenerateIntoContainer(s2);
          }
          const i3 = new z(t7, true);
          i3.isGlobal = true, s2.AddContent(i3);
        }
        s2.AddContent(D.EvalEnd()), s2.AddContent(D.End()), e2.variableDeclarations.size > 0 && (s2.name = "global decl", r2.AddToNamedContentOnly(s2)), r2.AddContent(D.Done());
        const o2 = new ie(r2, a2);
        return e2.runtimeObject = o2, e2.hadError ? null : (e2.FlattenContainersIn(r2), e2.ResolveReferences(e2), e2.hadError ? null : (o2.ResetState(), o2));
      }, this.ResolveList = (t6) => {
        let e3 = this._listDefs.get(t6);
        return e3 || null;
      }, this.ResolveListItem = function(t6, n2) {
        let i2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null, r2 = null;
        if (t6) return (r2 = e2._listDefs.get(t6)) ? r2.ItemNamed(n2) : null;
        {
          let t7 = null, r3 = null;
          for (const [, s2] of e2._listDefs.entries()) {
            const a2 = s2.ItemNamed(n2);
            a2 && (t7 ? e2.Error(`Ambiguous item name '${n2}' found in multiple sets, including ${r3.identifier} and ${s2.identifier}`, i2, false) : (t7 = a2, r3 = s2));
          }
          return t7;
        }
      }, this.FlattenContainersIn = (t6) => {
        const e3 = /* @__PURE__ */ new Set();
        if (t6.content) for (const n2 of t6.content) {
          const t7 = r(n2, k);
          t7 && e3.add(t7);
        }
        if (t6.namedContent) for (const [, n2] of t6.namedContent) {
          const t7 = r(n2, k);
          t7 && e3.add(t7);
        }
        for (const t7 of e3) this.TryFlattenContainer(t7), this.FlattenContainersIn(t7);
      }, this.TryFlattenContainer = (t6) => {
        if (t6.namedContent && t6.namedContent.size > 0 || t6.hasValidName || this._dontFlattenContainers.has(t6)) return;
        const e3 = r(t6.parent, k);
        if (e3) {
          let n2 = e3.content.indexOf(t6);
          e3.content.splice(n2, 1);
          const i2 = t6.ownDebugMetadata;
          if (t6.content) for (const r2 of t6.content) r2.parent = null, null !== i2 && null === r2.ownDebugMetadata && (r2.debugMetadata = i2), e3.InsertContent(r2, n2), n2 += 1;
        }
      }, this.Error = (t6, e3, i2) => {
        let r2 = i2 ? n.Warning : n.Error, s2 = "";
        if (e3 instanceof d ? (s2 += "TODO: ", r2 = n.Author) : s2 += i2 ? "WARNING: " : "ERROR: ", e3 && null !== e3.debugMetadata && e3.debugMetadata.startLineNumber >= 1 && (null != e3.debugMetadata.fileName && (s2 += `'${e3.debugMetadata.fileName}' `), s2 += `line ${e3.debugMetadata.startLineNumber}: `), s2 += t6, t6 = s2, null === this._errorHandler) throw new Error(t6);
        this._errorHandler(t6, r2), this._hadError = r2 === n.Error, this._hadWarning = r2 === n.Warning;
      }, this.ResetError = () => {
        this._hadError = false, this._hadWarning = false;
      }, this.IsExternal = (t6) => this.externals.has(t6), this.AddExternal = (t6) => {
        this.externals.has(t6.name) ? this.Error(`Duplicate EXTERNAL definition of '${t6.name}'`, t6, false) : t6.name && this.externals.set(t6.name, t6);
      }, this.DontFlattenContainer = (t6) => {
        this._dontFlattenContainers.add(t6);
      }, this.NameConflictError = (t6, e3, n2, i2) => {
        t6.Error(`${i2} '${e3}': name has already been used for a ${n2.typeName.toLowerCase()} on ${n2.debugMetadata}`);
      }, this.CheckForNamingCollisions = function(t6, n2, i2) {
        var s2;
        const a2 = (arguments.length > 3 && void 0 !== arguments[3] ? arguments[3] : "") || t6.typeName;
        if (_re.IsReservedKeyword(null == n2 ? void 0 : n2.name)) return void t6.Error(`'${n2}' cannot be used for the name of a ${a2.toLowerCase()} because it's a reserved keyword`);
        if (ft.IsBuiltIn((null == n2 ? void 0 : n2.name) || "")) return void t6.Error(`'${n2}' cannot be used for the name of a ${a2.toLowerCase()} because it's a built in function`);
        const o2 = r(e2.ContentWithNameAtLevel((null == n2 ? void 0 : n2.name) || "", st.Knot), ct);
        if (o2 && (o2 !== t6 || i2 === J.Arg)) return void e2.NameConflictError(t6, (null == n2 ? void 0 : n2.name) || "", o2, a2);
        if (i2 < J.List) return;
        for (const [i3, r2] of e2._listDefs) if ((null == n2 ? void 0 : n2.name) === i3 && t6 !== r2 && r2.variableAssignment !== t6 && e2.NameConflictError(t6, null == n2 ? void 0 : n2.name, r2, a2), !(t6 instanceof Mt)) for (const i4 of r2.itemDefinitions) (null == n2 ? void 0 : n2.name) === i4.name && e2.NameConflictError(t6, (null == n2 ? void 0 : n2.name) || "", i4, a2);
        if (i2 <= J.Var) return;
        const l2 = (null == n2 ? void 0 : n2.name) && e2.variableDeclarations.get(null == n2 ? void 0 : n2.name) || null;
        if (l2 && l2 !== t6 && l2.isGlobalDeclaration && null == l2.listDefinition && e2.NameConflictError(t6, (null == n2 ? void 0 : n2.name) || "", l2, a2), i2 < J.SubFlowAndWeave) return;
        const h2 = new ot(n2).ResolveFromContext(t6);
        if (h2 && h2 !== t6) e2.NameConflictError(t6, (null == n2 ? void 0 : n2.name) || "", h2, a2);
        else if (!(i2 < J.Arg) && i2 !== J.Arg) {
          let e3 = r(t6, ct);
          if (e3 || (e3 = ht(t6)), e3 && e3.hasParameters && e3.args) {
            for (const i3 of e3.args) if ((null === (s2 = i3.identifier) || void 0 === s2 ? void 0 : s2.name) === (null == n2 ? void 0 : n2.name)) return void t6.Error(`${a2} '${n2}': name has already been used for a argument to ${e3.identifier} on ${e3.debugMetadata}`);
          }
        }
      };
    }
    get typeName() {
      return "Story";
    }
    PreProcessTopLevelObjects(t5) {
      super.PreProcessTopLevelObjects(t5);
      const e2 = [];
      for (let n2 of t5) if (n2 instanceof Lt) {
        const i2 = n2, r2 = t5.indexOf(n2);
        if (t5.splice(r2, 1), i2.includedStory) {
          const n3 = [], s2 = i2.includedStory;
          if (null != s2.content) {
            for (const t6 of s2.content) t6 instanceof ct ? e2.push(t6) : n3.push(t6);
            n3.push(new it("\n")), t5.splice(r2, 0, ...n3);
          }
        }
      } else ;
      t5.splice(0, 0, ...e2);
    }
  };
  re.IsReservedKeyword = (t5) => {
    switch (t5) {
      case "true":
      case "false":
      case "not":
      case "return":
      case "else":
      case "VAR":
      case "CONST":
      case "temp":
      case "LIST":
      case "function":
        return true;
    }
    return false;
  };
  var se = class _se extends L {
    get isSingleString() {
      if (1 !== this.content.length) return false;
      return this.content[0] instanceof it;
    }
    constructor(t5) {
      super(), this.GenerateIntoContainer = (t6) => {
        t6.AddContent(D.BeginString());
        for (const e2 of this.content) t6.AddContent(e2.runtimeObject);
        t6.AddContent(D.EndString());
      }, this.toString = () => {
        let t6 = "";
        for (const e2 of this.content) t6 += e2;
        return t6;
      }, this.AddContent(t5);
    }
    get typeName() {
      return "String";
    }
    Equals(t5) {
      const e2 = r(t5, _se);
      if (null === e2) return false;
      if (!this.isSingleString || !e2.isSingleString) return false;
      return this.toString() === e2.toString();
    }
  };
  var ae = class extends c {
    constructor(t5) {
      let e2 = arguments.length > 1 && void 0 !== arguments[1] && arguments[1];
      super(), this.GenerateRuntimeObject = () => this.isStart ? D.BeginTag() : D.EndTag(), this.toString = () => this.isStart ? "#StartTag" : "#EndTag", this.isStart = t5, this.inChoice = e2;
    }
    get typeName() {
      return "Tag";
    }
  };
  var oe = class {
    constructor(t5) {
      this.rootPath = t5, this.ResolveInkFilename = () => {
        throw Error("Can't resolve filename because no FileHandler was provided when instantiating the parser / compiler.");
      }, this.LoadInkFileContents = () => {
        throw Error("Can't load ink content because no FileHandler was provided when instantiating the parser / compiler.");
      };
    }
  };
  var le = class _le extends tt {
    get fileHandler() {
      if (!this._fileHandler) throw new Error("No FileHandler defined");
      return this._fileHandler;
    }
    set fileHandler(t5) {
      this._fileHandler = t5;
    }
    constructor(t5) {
      var e2;
      let s2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null, a2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : null, o2 = arguments.length > 3 && void 0 !== arguments[3] ? arguments[3] : null, l2 = arguments.length > 4 && void 0 !== arguments[4] ? arguments[4] : null;
      if (super(t5), e2 = this, this.ParseStory = () => {
        const t6 = this.StatementsAtLevel(Gt.Top);
        return new re(t6, this._rootParser !== this);
      }, this.SeparatedList = (t6, e3) => {
        const n2 = this.Parse(t6);
        if (null === n2) return null;
        const i2 = [];
        for (i2.push(n2); ; ) {
          const n3 = this.BeginRule();
          if (null === e3()) {
            this.FailRule(n3);
            break;
          }
          const r2 = this.Parse(t6);
          if (null === r2) {
            this.FailRule(n3);
            break;
          }
          this.SucceedRule(n3), i2.push(r2);
        }
        return i2;
      }, this.CreateDebugMetadata = (t6, e3) => {
        const n2 = new Ot();
        return n2.startLineNumber = ((null == t6 ? void 0 : t6.lineIndex) || 0) + 1, n2.endLineNumber = e3.lineIndex + 1, n2.startCharacterNumber = ((null == t6 ? void 0 : t6.characterInLineIndex) || 0) + 1, n2.endCharacterNumber = e3.characterInLineIndex + 1, n2.fileName = this._filename, n2;
      }, this.RuleDidSucceed = (t6, e3, n2) => {
        const i2 = r(t6, c);
        i2 && (i2.debugMetadata = this.CreateDebugMetadata(e3, n2));
        const s3 = Array.isArray(t6) ? t6 : null;
        if (null !== s3) for (const t7 of s3) {
          r(t7, c) && (t7.hasOwnDebugMetadata || (t7.debugMetadata = this.CreateDebugMetadata(e3, n2)));
        }
        const a3 = r(t6, ut);
        null != a3 && (a3.debugMetadata = this.CreateDebugMetadata(e3, n2));
      }, this.OnStringParserError = function(t6, i2) {
        let r2 = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : 0, s3 = arguments.length > 3 && void 0 !== arguments[3] && arguments[3];
        let a3 = s3 ? "WARNING:" : "ERROR:";
        if (null !== e2._filename && (a3 += ` '${e2._filename}'`), a3 += ` line ${r2 + 1}: ${t6}`, null === e2._externalErrorHandler) throw new Error(a3);
        e2._externalErrorHandler(a3, s3 ? n.Warning : n.Error);
      }, this.AuthorWarning = () => {
        this.Whitespace();
        const t6 = this.Parse(this.IdentifierWithMetadata);
        if (null === t6 || "TODO" !== t6.name) return null;
        this.Whitespace(), this.ParseString(":"), this.Whitespace();
        const e3 = this.ParseUntilCharactersFromString("\n\r");
        return e3 ? new d(e3) : null;
      }, this.ExtendIdentifierCharacterRanges = (t6) => {
        const e3 = _le.ListAllCharacterRanges();
        for (const n2 of e3) t6.AddCharacters(n2.ToCharacterSet());
      }, this._parsingChoice = false, this.Choice = () => {
        let t6 = true, e3 = this.Interleave(this.OptionalExclude(this.Whitespace), this.String("*"));
        if (!e3) {
          if (e3 = this.Interleave(this.OptionalExclude(this.Whitespace), this.String("+")), null === e3) return null;
          t6 = false;
        }
        const n2 = this.Parse(this.BracketedName);
        this.Whitespace(), null != n2 && this.Newline();
        const i2 = this.Parse(this.ChoiceCondition);
        if (this.Whitespace(), this._parsingChoice) throw new Error("Already parsing a choice - shouldn't have nested choices");
        this._parsingChoice = true;
        let s3 = null;
        const a3 = this.Parse(this.MixedTextAndLogic);
        a3 && (s3 = new dt(a3));
        let o3 = null, l3 = null;
        const h2 = null !== this.ParseString("[");
        if (h2) {
          this.EndTagIfNecessary(s3);
          const t7 = this.Parse(this.MixedTextAndLogic);
          null !== t7 && (o3 = new dt(t7)), this.Expect(this.String("]"), "closing ']' for weave-style option"), this.EndTagIfNecessary(o3);
          let e4 = this.Parse(this.MixedTextAndLogic);
          null !== e4 && (l3 = new dt(e4));
        }
        this.Whitespace(), this.EndTagIfNecessary(null != l3 ? l3 : s3);
        const u2 = this.Parse(this.MultiDivert);
        this._parsingChoice = false, this.Whitespace();
        const c2 = !s3 && !l3 && !o3;
        if (c2 && null === u2 && this.Warning("Choice is completely empty. Interpretting as a default fallback choice. Add a divert arrow to remove this warning: * ->"), s3 || !h2 || o3 || this.Warning("Blank choice - if you intended a default fallback choice, use the `* ->` syntax"), l3 || (l3 = new dt()), this.EndTagIfNecessary(l3), null !== u2) for (const t7 of u2) {
          const e4 = r(t7, vt);
          e4 && e4.isEmpty || l3.AddContent(t7);
        }
        l3.AddContent(new it("\n"));
        const d2 = new X(s3, o3, l3);
        return n2 && (d2.identifier = n2), d2.indentationDepth = e3.length, d2.hasWeaveStyleInlineBrackets = h2, d2.condition = i2, d2.onceOnly = t6, d2.isInvisibleDefault = c2, d2;
      }, this.ChoiceCondition = () => {
        const t6 = this.Interleave(this.ChoiceSingleCondition, this.ChoiceConditionsSpace);
        return null === t6 ? null : 1 === t6.length ? t6[0] : new gt(t6);
      }, this.ChoiceConditionsSpace = () => (this.Newline(), this.Whitespace(), Q), this.ChoiceSingleCondition = () => {
        if (null === this.ParseString("{")) return null;
        const t6 = this.Expect(this.Expression, "choice condition inside { }");
        return this.DisallowIncrement(t6), this.Expect(this.String("}"), "closing '}' for choice condition"), t6;
      }, this.Gather = () => {
        const t6 = this.Parse(this.GatherDashes);
        if (null === t6) return null;
        const e3 = Number(t6), n2 = this.Parse(this.BracketedName), i2 = new at(n2, e3);
        return this.Newline(), i2;
      }, this.GatherDashes = () => {
        this.Whitespace();
        let t6 = 0;
        for (; null !== this.ParseDashNotArrow(); ) t6 += 1, this.Whitespace();
        return 0 === t6 ? null : t6;
      }, this.ParseDashNotArrow = () => {
        const t6 = this.BeginRule();
        return null === this.ParseString("->") && "-" === this.ParseSingleCharacter() ? this.SucceedRule(t6) : this.FailRule(t6);
      }, this.BracketedName = () => {
        if (null === this.ParseString("(")) return null;
        this.Whitespace();
        const t6 = this.Parse(this.IdentifierWithMetadata);
        return null === t6 ? null : (this.Whitespace(), this.Expect(this.String(")"), "closing ')' for bracketed name"), t6);
      }, this.InnerConditionalContent = (t6) => {
        if (void 0 === t6) {
          const t7 = this.Parse(this.ConditionExpression), e4 = this.Parse((() => this.InnerConditionalContent(t7)));
          return null === e4 ? null : e4;
        }
        let e3;
        const n2 = null !== t6, i2 = null === this.Parse(this.Newline);
        if (i2 && !n2) return null;
        if (i2) e3 = this.InlineConditionalBranches();
        else {
          if (e3 = this.MultilineConditionalBranches(), null === e3) {
            if (t6) {
              let t7 = this.StatementsAtLevel(Gt.InnerBlock);
              if (null !== t7) {
                e3 = [new Pt(t7)];
                const n3 = this.Parse(this.SingleMultilineCondition);
                n3 && (n3.isElse || (this.ErrorWithParsedObject("Expected an '- else:' clause here rather than an extra condition", n3), n3.isElse = true), e3.push(n3));
              }
            }
            if (null === e3) return null;
          } else if (1 === e3.length && e3[0].isElse && t6) {
            const t7 = new Pt(null);
            t7.isTrueBranch = true, e3.unshift(t7);
          }
          if (t6) {
            let t7 = false;
            for (let n3 = 0; n3 < e3.length; ++n3) {
              const i3 = e3[n3], r2 = n3 === e3.length - 1;
              i3.ownExpression ? (i3.matchingEquality = true, t7 = true) : t7 && r2 ? (i3.matchingEquality = true, i3.isElse = true) : !r2 && e3.length > 2 ? this.ErrorWithParsedObject("Only final branch can be an 'else'. Did you miss a ':'?", i3) : 0 === n3 ? i3.isTrueBranch = true : i3.isElse = true;
            }
          } else {
            for (let t7 = 0; t7 < e3.length; ++t7) {
              const n3 = e3[t7], i3 = t7 === e3.length - 1;
              if (null === n3.ownExpression) if (i3) n3.isElse = true;
              else if (n3.isElse) {
                const t8 = e3[e3.length - 1];
                t8.isElse ? this.ErrorWithParsedObject("Multiple 'else' cases. Can have a maximum of one, at the end.", t8) : this.ErrorWithParsedObject("'else' case in conditional should always be the final one", n3);
              } else this.ErrorWithParsedObject("Branch doesn't have condition. Are you missing a ':'? ", n3);
            }
            1 === e3.length && null === e3[0].ownExpression && this.ErrorWithParsedObject("Condition block with no conditions", e3[0]);
          }
        }
        if (null === e3) return null;
        for (const t7 of e3) t7.isInline = i2;
        return new nt(t6, e3);
      }, this.InlineConditionalBranches = () => {
        const t6 = this.Interleave(this.MixedTextAndLogic, this.Exclude(this.String("|")), null, false);
        if (null === t6 || 0 === t6.length) return null;
        const e3 = [];
        if (t6.length > 2) this.Error("Expected one or two alternatives separated by '|' in inline conditional");
        else {
          const n2 = new Pt(t6[0]);
          if (n2.isTrueBranch = true, e3.push(n2), t6.length > 1) {
            const n3 = new Pt(t6[1]);
            n3.isElse = true, e3.push(n3);
          }
        }
        return e3;
      }, this.MultilineConditionalBranches = () => {
        this.MultilineWhitespace();
        const t6 = this.OneOrMore(this.SingleMultilineCondition);
        return null === t6 ? null : (this.MultilineWhitespace(), t6);
      }, this.SingleMultilineCondition = () => {
        if (this.Whitespace(), null !== this.ParseString("->") || null === this.ParseString("-")) return null;
        this.Whitespace();
        let t6 = null;
        const e3 = null !== this.Parse(this.ElseExpression);
        e3 || (t6 = this.Parse(this.ConditionExpression));
        let n2 = this.StatementsAtLevel(Gt.InnerBlock);
        null === t6 && null === n2 && (this.Error("expected content for the conditional branch following '-'"), n2 = [new it("")]), this.MultilineWhitespace();
        const i2 = new Pt(n2);
        return i2.ownExpression = t6, i2.isElse = e3, i2;
      }, this.ConditionExpression = () => {
        const t6 = this.Parse(this.Expression);
        return null === t6 ? null : (this.DisallowIncrement(t6), this.Whitespace(), null === this.ParseString(":") ? null : t6);
      }, this.ElseExpression = () => null === this.ParseString("else") ? null : (this.Whitespace(), null === this.ParseString(":") ? null : Q), this._nonTextPauseCharacters = null, this._nonTextEndCharacters = null, this._notTextEndCharactersChoice = null, this._notTextEndCharactersString = null, this.TrimEndWhitespace = (t6, e3) => {
        if (t6.length > 0) {
          const n2 = t6.length - 1, i2 = t6[n2];
          if (i2 instanceof it) {
            const r2 = i2;
            r2.text = r2.text.replace(new RegExp(/[ \t]+$/g), ""), e3 ? r2.text += " " : 0 === r2.text.length && (t6.splice(n2, 1), this.TrimEndWhitespace(t6, false));
          }
        }
      }, this.LineOfMixedTextAndLogic = () => {
        this.Parse(this.Whitespace);
        let t6 = this.Parse(this.MixedTextAndLogic);
        if (!t6 || !t6.length) return null;
        const e3 = t6[0];
        if (e3 && e3.text && e3.text.startsWith("return") && this.Warning("Do you need a '~' before 'return'? If not, perhaps use a glue: <> (since it's lowercase) or rewrite somehow?"), 0 === t6.length) return null;
        return t6[t6.length - 1] instanceof vt || this.TrimEndWhitespace(t6, false), this.EndTagIfNecessary(t6), t6.length > 0 && t6[0] instanceof ae && t6[0].isStart || t6.push(new it("\n")), this.Expect(this.EndOfLine, "end of line", this.SkipToNextLine), t6;
      }, this.MixedTextAndLogic = () => {
        null !== this.ParseObject(this.Spaced(this.String("~"))) && this.Error("You shouldn't use a '~' here - tildas are for logic that's on its own line. To do inline logic, use { curly braces } instead");
        let t6 = this.Interleave(this.Optional(this.ContentText), this.Optional(this.InlineLogicOrGlueOrStartTag));
        if (!this._parsingChoice) {
          const e3 = this.Parse(this.MultiDivert);
          null !== e3 && (null === t6 && (t6 = []), this.EndTagIfNecessary(t6), this.TrimEndWhitespace(t6, true), t6.push(...e3));
        }
        return t6 || null;
      }, this.ContentText = () => this.ContentTextAllowingEscapeChar(), this.ContentTextAllowingEscapeChar = () => {
        let t6 = null;
        for (; ; ) {
          let e3 = this.Parse(this.ContentTextNoEscape);
          const n2 = null !== this.ParseString("\\");
          if (!n2 && null === e3) break;
          if (null === t6 && (t6 = ""), null !== e3 && (t6 += String(e3)), n2) {
            t6 += this.ParseSingleCharacter();
          }
        }
        return null !== t6 ? new it(t6) : null;
      }, this.ContentTextNoEscape = () => {
        null === this._nonTextPauseCharacters && (this._nonTextPauseCharacters = new $("-<")), null === this._nonTextEndCharacters && (this._nonTextEndCharacters = new $("{}|\n\r\\#"), this._notTextEndCharactersChoice = new $(this._nonTextEndCharacters), this._notTextEndCharactersChoice.AddCharacters("[]"), this._notTextEndCharactersString = new $(this._nonTextEndCharacters), this._notTextEndCharactersString.AddCharacters('"'));
        let t6 = null;
        t6 = this.parsingStringExpression ? this._notTextEndCharactersString : this._parsingChoice ? this._notTextEndCharactersChoice : this._nonTextEndCharacters;
        const e3 = this.ParseUntil((() => this.OneOf(this.tagActive ? [this.EndOfLine, this.Glue] : [this.ParseDivertArrow, this.ParseThreadArrow, this.EndOfLine, this.Glue])), this._nonTextPauseCharacters, t6);
        return null !== e3 ? e3 : null;
      }, this.MultiDivert = () => {
        this.Whitespace();
        let t6 = [];
        const e3 = this.Parse(this.StartThread);
        if (e3) return t6 = [e3], t6;
        const n2 = this.Interleave(this.ParseDivertArrowOrTunnelOnwards, this.DivertIdentifierWithArguments);
        if (!n2) return null;
        t6 = [], this.EndTagIfNecessary(t6);
        for (let e4 = 0; e4 < n2.length; ++e4) {
          if (e4 % 2 == 0) {
            if ("->->" === n2[e4]) {
              0 === e4 || e4 === n2.length - 1 || e4 === n2.length - 2 || this.Error("Tunnel onwards '->->' must only come at the begining or the start of a divert");
              const i2 = new _t();
              if (e4 < n2.length - 1) {
                const t7 = r(n2[e4 + 1], vt);
                i2.divertAfter = t7;
              }
              t6.push(i2);
              break;
            }
          } else {
            const i2 = n2[e4];
            e4 < n2.length - 1 && (i2.isTunnel = true), t6.push(i2);
          }
        }
        if (0 === t6.length && 1 === n2.length) {
          const e4 = new vt(null);
          e4.isEmpty = true, t6.push(e4), this._parsingChoice || this.Error("Empty diverts (->) are only valid on choices");
        }
        return t6;
      }, this.StartThread = () => {
        if (this.Whitespace(), null === this.ParseThreadArrow()) return null;
        this.Whitespace();
        const t6 = this.Expect(this.DivertIdentifierWithArguments, "target for new thread", (() => new vt(null)));
        return t6.isThread = true, t6;
      }, this.DivertIdentifierWithArguments = () => {
        this.Whitespace();
        const t6 = this.Parse(this.DotSeparatedDivertPathComponents);
        if (!t6) return null;
        this.Whitespace();
        const e3 = this.Parse(this.ExpressionFunctionCallArguments);
        this.Whitespace();
        const n2 = new ot(t6);
        return new vt(n2, e3);
      }, this.SingleDivert = () => {
        const t6 = this.Parse(this.MultiDivert);
        if (!t6) return null;
        if (1 !== t6.length) return null;
        if (t6[0] instanceof _t) return null;
        const e3 = t6[0];
        return e3.isTunnel ? null : e3;
      }, this.DotSeparatedDivertPathComponents = () => this.Interleave(this.Spaced(this.IdentifierWithMetadata), this.Exclude(this.String("."))), this.ParseDivertArrowOrTunnelOnwards = () => {
        let t6 = 0;
        for (; null !== this.ParseString("->"); ) t6 += 1;
        return 0 === t6 ? null : 1 === t6 ? "->" : (2 === t6 || this.Error("Unexpected number of arrows in divert. Should only have '->' or '->->'"), "->->");
      }, this.ParseDivertArrow = () => this.ParseString("->"), this.ParseThreadArrow = () => this.ParseString("<-"), this._binaryOperators = [], this._maxBinaryOpLength = 0, this.TempDeclarationOrAssignment = () => {
        this.Whitespace();
        const t6 = this.ParseTempKeyword();
        this.Whitespace();
        let e3 = null;
        if (e3 = t6 ? this.Expect(this.IdentifierWithMetadata, "variable name") : this.Parse(this.IdentifierWithMetadata), null === e3) return null;
        this.Whitespace();
        const n2 = null !== this.ParseString("+"), i2 = null !== this.ParseString("-");
        if (n2 && i2 && this.Error("Unexpected sequence '+-'"), null === this.ParseString("=")) return t6 && this.Error("Expected '='"), null;
        const r2 = this.Expect(this.Expression, "value expression to be assigned");
        if (n2 || i2) {
          return new Dt(e3, r2, n2);
        }
        return new At({ variableIdentifier: e3, assignedExpression: r2, isTemporaryNewDeclaration: t6 });
      }, this.DisallowIncrement = (t6) => {
        t6 instanceof Dt && this.Error("Can't use increment/decrement here. It can only be used on a ~ line");
      }, this.ParseTempKeyword = () => {
        const t6 = this.BeginRule();
        return "temp" === this.Parse(this.Identifier) ? (this.SucceedRule(t6), true) : (this.FailRule(t6), false);
      }, this.ReturnStatement = () => {
        this.Whitespace();
        if ("return" !== this.Parse(this.Identifier)) return null;
        this.Whitespace();
        const t6 = this.Parse(this.Expression);
        return new lt(t6);
      }, this.Expression = function() {
        let t6 = arguments.length > 0 && void 0 !== arguments[0] ? arguments[0] : 0;
        e2.Whitespace();
        let n2 = e2.ExpressionUnary();
        if (null === n2) return null;
        for (e2.Whitespace(); ; ) {
          const i2 = e2.BeginRule(), r2 = e2.ParseInfixOperator();
          if (!(null !== r2 && r2.precedence > t6)) {
            e2.FailRule(i2);
            break;
          }
          {
            const t7 = `right side of '${r2.type}' expression`, s3 = e2.Expect((() => e2.ExpressionInfixRight(n2, r2)), t7);
            if (null === s3) return e2.FailRule(i2), null;
            n2 = e2.SucceedRule(i2, s3);
          }
        }
        return e2.Whitespace(), n2;
      }, this.ExpressionUnary = () => {
        const t6 = this.Parse(this.ExpressionDivertTarget);
        if (null !== t6) return t6;
        let e3 = this.OneOf([this.String("-"), this.String("!")]);
        null === e3 && (e3 = this.Parse(this.ExpressionNot)), this.Whitespace();
        let n2 = this.OneOf([this.ExpressionList, this.ExpressionParen, this.ExpressionFunctionCall, this.ExpressionVariableName, this.ExpressionLiteral]);
        if (null === n2 && null !== e3 && (n2 = this.ExpressionUnary()), null === n2) return null;
        null !== e3 && (n2 = M.WithInner(n2, e3)), this.Whitespace();
        const i2 = this.OneOf([this.String("++"), this.String("--")]);
        if (null !== i2) {
          const t7 = "++" === i2;
          if (n2 instanceof mt) {
            n2 = new Dt(n2.identifier, t7);
          } else this.Error(`can only increment and decrement variables, but saw '${n2}'.`);
        }
        return n2;
      }, this.ExpressionNot = () => {
        const t6 = this.Identifier();
        return "not" === t6 ? t6 : null;
      }, this.ExpressionLiteral = () => this.OneOf([this.ExpressionFloat, this.ExpressionInt, this.ExpressionBool, this.ExpressionString]), this.ExpressionDivertTarget = () => {
        this.Whitespace();
        const t6 = this.Parse(this.SingleDivert);
        return !t6 || t6 && t6.isThread ? null : (this.Whitespace(), new Ct(t6));
      }, this.ExpressionInt = () => {
        const t6 = this.ParseInt();
        return null === t6 ? null : new B(t6, "int");
      }, this.ExpressionFloat = () => {
        const t6 = this.ParseFloat();
        return null === t6 ? null : new B(t6, "float");
      }, this.ExpressionString = () => {
        if (null === this.ParseString('"')) return null;
        this.parsingStringExpression = true;
        let t6 = this.Parse(this.MixedTextAndLogic);
        return this.Expect(this.String('"'), "close quote for string expression"), this.parsingStringExpression = false, null === t6 ? t6 = [new it("")] : t6.find(((t7) => t7 instanceof vt)) && this.Error("String expressions cannot contain diverts (->)"), new se(t6);
      }, this.ExpressionBool = () => {
        const t6 = this.Parse(this.Identifier);
        return "true" === t6 ? new B(true, "bool") : "false" === t6 ? new B(false, "bool") : null;
      }, this.ExpressionFunctionCall = () => {
        const t6 = this.Parse(this.IdentifierWithMetadata);
        if (null === t6) return null;
        this.Whitespace();
        const e3 = this.Parse(this.ExpressionFunctionCallArguments);
        return null === e3 ? null : new ft(t6, e3);
      }, this.ExpressionFunctionCallArguments = () => {
        if (null === this.ParseString("(")) return null;
        const t6 = this.Exclude(this.String(","));
        let e3 = this.Interleave(this.Expression, t6);
        return null === e3 && (e3 = []), this.Whitespace(), this.Expect(this.String(")"), "closing ')' for function call"), e3;
      }, this.ExpressionVariableName = () => {
        const t6 = this.Interleave(this.IdentifierWithMetadata, this.Exclude(this.Spaced(this.String("."))));
        return null === t6 || re.IsReservedKeyword(t6[0].name) ? null : new mt(t6);
      }, this.ExpressionParen = () => {
        if (null === this.ParseString("(")) return null;
        const t6 = this.Parse(this.Expression);
        return null === t6 ? null : (this.Whitespace(), this.Expect(this.String(")"), "closing parenthesis ')' for expression"), t6);
      }, this.ExpressionInfixRight = (t6, e3) => {
        if (!t6) return null;
        this.Whitespace();
        const n2 = this.Parse((() => this.Expression(e3.precedence)));
        if (n2) {
          return new G(t6, n2, e3.type);
        }
        return null;
      }, this.ParseInfixOperator = () => {
        for (const t6 of this._binaryOperators) {
          const e3 = this.BeginRule();
          if (null !== this.ParseString(t6.type)) {
            if (t6.requireWhitespace && null === this.Whitespace()) {
              this.FailRule(e3);
              continue;
            }
            return this.SucceedRule(e3, t6);
          }
          this.FailRule(e3);
        }
        return null;
      }, this.ExpressionList = () => {
        if (this.Whitespace(), null === this.ParseString("(")) return null;
        this.Whitespace();
        const t6 = this.SeparatedList(this.ListMember, this.Spaced(this.String(",")));
        return this.Whitespace(), null === this.ParseString(")") ? null : new Bt(t6);
      }, this.ListMember = () => {
        this.Whitespace();
        let t6 = this.Parse(this.IdentifierWithMetadata);
        if (null === t6) return null;
        if (null !== this.ParseString(".")) {
          const e3 = this.Expect(this.IdentifierWithMetadata, `element name within the set ${t6}`);
          t6.name += `.${null == e3 ? void 0 : e3.name}`;
        }
        return this.Whitespace(), t6;
      }, this.RegisterExpressionOperators = () => {
        this.RegisterBinaryOperator("&&", 1), this.RegisterBinaryOperator("||", 1), this.RegisterBinaryOperator("and", 1, true), this.RegisterBinaryOperator("or", 1, true), this.RegisterBinaryOperator("==", 2), this.RegisterBinaryOperator(">=", 2), this.RegisterBinaryOperator("<=", 2), this.RegisterBinaryOperator("<", 2), this.RegisterBinaryOperator(">", 2), this.RegisterBinaryOperator("!=", 2), this.RegisterBinaryOperator("?", 3), this.RegisterBinaryOperator("has", 3, true), this.RegisterBinaryOperator("!?", 3), this.RegisterBinaryOperator("hasnt", 3, true), this.RegisterBinaryOperator("^", 3), this.RegisterBinaryOperator("+", 4), this.RegisterBinaryOperator("-", 5), this.RegisterBinaryOperator("*", 6), this.RegisterBinaryOperator("/", 7), this.RegisterBinaryOperator("%", 8), this.RegisterBinaryOperator("mod", 8, true);
      }, this.RegisterBinaryOperator = function(t6, n2) {
        const i2 = new Vt(t6, n2, arguments.length > 2 && void 0 !== arguments[2] && arguments[2]);
        e2._binaryOperators.push(i2), e2._maxBinaryOpLength = Math.max(e2._maxBinaryOpLength, t6.length);
      }, this._openFilenames = [], this.IncludeStatement = () => {
        if (this.Whitespace(), null === this.ParseString("INCLUDE")) return null;
        this.Whitespace();
        let t6 = this.Expect((() => this.ParseUntilCharactersFromString("\n\r")), "filename for include statement");
        t6 = t6.replace(new RegExp(/[ \t]+$/g), "");
        const e3 = this.fileHandler.ResolveInkFilename(t6);
        if (this.FilenameIsAlreadyOpen(e3)) return this.Error(`Recursive INCLUDE detected: '${e3}' is already open.`), this.ParseUntilCharactersFromString("\r\n"), new Lt(null);
        this.AddOpenFilename(e3);
        let n2 = null, i2 = "";
        try {
          i2 = this._rootParser.fileHandler.LoadInkFileContents(e3);
        } catch (e4) {
          this.Error(`Failed to load: '${t6}'.
Error:${e4}`);
        }
        if (null != i2) {
          n2 = new _le(i2, t6, this._externalErrorHandler, this._rootParser, this.fileHandler).ParseStory();
        }
        return this.RemoveOpenFilename(e3), new Lt(n2);
      }, this.FilenameIsAlreadyOpen = (t6) => this._rootParser._openFilenames.includes(t6), this.AddOpenFilename = (t6) => {
        this._rootParser._openFilenames.push(t6);
      }, this.RemoveOpenFilename = (t6) => {
        this._rootParser._openFilenames.splice(this._rootParser._openFilenames.indexOf(t6), 1);
      }, this.KnotDefinition = () => {
        const t6 = this.Parse(this.KnotDeclaration);
        if (null === t6) return null;
        this.Expect(this.EndOfLine, "end of line after knot name definition", this.SkipToNextLine);
        const e3 = this.Expect((() => this.StatementsAtLevel(Gt.Knot)), "at least one line within the knot", this.KnotStitchNoContentRecoveryRule);
        return new jt(t6.name, e3, t6.args, t6.isFunction);
      }, this.KnotDeclaration = () => {
        if (this.Whitespace(), null === this.KnotTitleEquals()) return null;
        this.Whitespace();
        const t6 = this.Parse(this.IdentifierWithMetadata);
        let e3;
        const n2 = "function" === (null == t6 ? void 0 : t6.name);
        n2 ? (this.Expect(this.Whitespace, "whitespace after the 'function' keyword"), e3 = this.Parse(this.IdentifierWithMetadata)) : e3 = t6, null === e3 && (this.Error("Expected the name of the " + (n2 ? "function" : "knot")), e3 = new ut("")), this.Whitespace();
        const i2 = this.Parse(this.BracketedKnotDeclArguments);
        return this.Whitespace(), this.Parse(this.KnotTitleEquals), new Ft(e3, i2, n2);
      }, this.KnotTitleEquals = () => {
        const t6 = this.ParseCharactersFromString("=");
        return null === t6 || t6.length <= 1 ? null : t6;
      }, this.StitchDefinition = () => {
        const t6 = this.Parse(this.StitchDeclaration);
        if (null === t6) return null;
        this.Expect(this.EndOfLine, "end of line after stitch name", this.SkipToNextLine);
        const e3 = this.Expect((() => this.StatementsAtLevel(Gt.Stitch)), "at least one line within the stitch", this.KnotStitchNoContentRecoveryRule);
        return new $t(t6.name, e3, t6.args, t6.isFunction);
      }, this.StitchDeclaration = () => {
        if (this.Whitespace(), null === this.ParseString("=")) return null;
        if (null !== this.ParseString("=")) return null;
        this.Whitespace();
        const t6 = null !== this.ParseString("function");
        t6 && this.Whitespace();
        const e3 = this.Parse(this.IdentifierWithMetadata);
        if (null === e3) return null;
        this.Whitespace();
        const n2 = this.Parse(this.BracketedKnotDeclArguments);
        return this.Whitespace(), new Ft(e3, n2, t6);
      }, this.KnotStitchNoContentRecoveryRule = () => {
        this.ParseUntil(this.KnotDeclaration, new $("="), null);
        return [new it("<ERROR IN FLOW>")];
      }, this.BracketedKnotDeclArguments = () => {
        if (null === this.ParseString("(")) return null;
        let t6 = this.Interleave(this.Spaced(this.FlowDeclArgument), this.Exclude(this.String(",")));
        return this.Expect(this.String(")"), "closing ')' for parameter list"), null === t6 && (t6 = []), t6;
      }, this.FlowDeclArgument = () => {
        const t6 = this.Parse(this.IdentifierWithMetadata);
        this.Whitespace();
        const e3 = this.ParseDivertArrow();
        this.Whitespace();
        const n2 = this.Parse(this.IdentifierWithMetadata);
        if (null == t6 && null === n2) return null;
        const r2 = new i();
        return null !== e3 && (r2.isDivertTarget = true), null !== t6 && "ref" === t6.name ? (null === n2 && this.Error("Expected an parameter name after 'ref'"), r2.identifier = n2, r2.isByReference = true) : (r2.isDivertTarget ? r2.identifier = n2 : r2.identifier = t6, null === r2.identifier && this.Error("Expected an parameter name"), r2.isByReference = false), r2;
      }, this.ExternalDeclaration = () => {
        this.Whitespace();
        const t6 = this.Parse(this.IdentifierWithMetadata);
        if (null === t6 || "EXTERNAL" != t6.name) return null;
        this.Whitespace();
        const e3 = this.Expect(this.IdentifierWithMetadata, "name of external function") || new ut("");
        this.Whitespace();
        let n2 = this.Expect(this.BracketedKnotDeclArguments, `declaration of arguments for EXTERNAL, even if empty, i.e. 'EXTERNAL ${e3}()'`);
        null === n2 && (n2 = []);
        const i2 = n2.map(((t7) => {
          var e4;
          return null === (e4 = t7.identifier) || void 0 === e4 ? void 0 : e4.name;
        })).filter(u);
        return new It(e3, i2);
      }, this._identifierCharSet = null, this.LogicLine = () => {
        if (this.Whitespace(), null === this.ParseString("~")) return null;
        this.Whitespace();
        let t6 = this.Expect((() => this.OneOf([this.ReturnStatement, this.TempDeclarationOrAssignment, this.Expression])), "expression after '~'", this.SkipToNextLine);
        if (null === t6) return new dt();
        t6 instanceof L && !(t6 instanceof ft || t6 instanceof Dt) && this.Error("Logic following a '~' can't be that type of expression. It can only be something like:\n	~ return\n	~ var x = blah\n	~ x++\n	~ myFunction()");
        const e3 = r(t6, ft);
        return e3 && (e3.shouldPopReturnedValue = true), null !== t6.Find(ft)() && (t6 = new dt(t6, new it("\n"))), this.Expect(this.EndOfLine, "end of line", this.SkipToNextLine), t6;
      }, this.VariableDeclaration = () => {
        this.Whitespace();
        if ("VAR" !== this.Parse(this.Identifier)) return null;
        this.Whitespace();
        const t6 = this.Expect(this.IdentifierWithMetadata, "variable name");
        this.Whitespace(), this.Expect(this.String("="), "the '=' for an assignment of a value, e.g. '= 5' (initial values are mandatory)"), this.Whitespace();
        const e3 = this.Expect(this.Expression, "initial value for ");
        if (e3) {
          if (e3 instanceof B || e3 instanceof se || e3 instanceof Ct || e3 instanceof mt || e3 instanceof Bt || this.Error("initial value for a variable must be a number, constant, list or divert target"), null !== this.Parse(this.ListElementDefinitionSeparator)) this.Error("Unexpected ','. If you're trying to declare a new list, use the LIST keyword, not VAR");
          else if (e3 instanceof se) {
            e3.isSingleString || this.Error("Constant strings cannot contain any logic.");
          }
          return new At({ assignedExpression: e3, isGlobalDeclaration: true, variableIdentifier: t6 });
        }
        return null;
      }, this.ListDeclaration = () => {
        this.Whitespace();
        if ("LIST" != this.Parse(this.Identifier)) return null;
        this.Whitespace();
        const t6 = this.Expect(this.IdentifierWithMetadata, "list name");
        this.Whitespace(), this.Expect(this.String("="), "the '=' for an assignment of the list definition"), this.Whitespace();
        const e3 = this.Expect(this.ListDefinition, "list item names");
        return e3 ? (e3.identifier = new ut(t6.name), new At({ variableIdentifier: t6, listDef: e3 })) : null;
      }, this.ListDefinition = () => {
        this.AnyWhitespace();
        const t6 = this.SeparatedList(this.ListElementDefinition, this.ListElementDefinitionSeparator);
        return null === t6 ? null : new Tt(t6);
      }, this.ListElementDefinitionSeparator = () => (this.AnyWhitespace(), null === this.ParseString(",") ? null : (this.AnyWhitespace(), ",")), this.ListElementDefinition = () => {
        const t6 = null !== this.ParseString("(");
        let e3 = t6;
        this.Whitespace();
        const n2 = this.Parse(this.IdentifierWithMetadata);
        if (null === n2) return null;
        this.Whitespace(), t6 && null != this.ParseString(")") && (e3 = false, this.Whitespace());
        let i2 = null;
        if (null !== this.ParseString("=")) {
          this.Whitespace();
          const t7 = this.Expect(this.ExpressionInt, "value to be assigned to list item");
          null !== t7 && (i2 = t7.value), e3 && (this.Whitespace(), null !== this.ParseString(")") && (e3 = false));
        }
        return e3 && this.Error("Expected closing ')'"), new Mt(n2, t6, i2);
      }, this.ConstDeclaration = () => {
        this.Whitespace();
        if ("CONST" !== this.Parse(this.Identifier)) return null;
        this.Whitespace();
        const t6 = this.Expect(this.IdentifierWithMetadata, "constant name");
        this.Whitespace(), this.Expect(this.String("="), "the '=' for an assignment of a value, e.g. '= 5' (initial values are mandatory)"), this.Whitespace();
        const e3 = this.Expect(this.Expression, "initial value for ");
        if (e3 instanceof B || e3 instanceof Ct || e3 instanceof se) {
          if (e3 instanceof se) {
            e3.isSingleString || this.Error("Constant strings cannot contain any logic.");
          }
        } else this.Error("initial value for a constant must be a number or divert target");
        return new rt(t6, e3);
      }, this.InlineLogicOrGlueOrStartTag = () => this.OneOf([this.InlineLogic, this.Glue, this.StartTag]), this.Glue = () => null !== this.ParseString("<>") ? new Rt(new kt()) : null, this.InlineLogic = () => {
        if (null === this.ParseString("{")) return null;
        let t6 = this.parsingStringExpression, e3 = this.tagActive;
        this.Whitespace();
        const n2 = this.Expect(this.InnerLogic, "some kind of logic, conditional or sequence within braces: { ... }");
        if (null === n2) return this.parsingStringExpression = t6, null;
        this.DisallowIncrement(n2);
        let i2 = r(n2, dt);
        return i2 || (i2 = new dt(n2)), this.Whitespace(), this.Expect(this.String("}"), "closing brace '}' for inline logic"), this.parsingStringExpression = t6, e3 || this.EndTagIfNecessary(i2), i2;
      }, this.InnerLogic = () => {
        this.Whitespace();
        const t6 = this.ParseObject(this.SequenceTypeAnnotation);
        if (null !== t6) {
          const e4 = this.Expect(this.InnerSequenceObjects, "sequence elements (for cycle/stoping etc)");
          return null === e4 ? null : new wt(e4, t6);
        }
        const e3 = this.Parse(this.ConditionExpression);
        if (e3) {
          return this.Expect((() => this.InnerConditionalContent(e3)), "conditional content following query");
        }
        const n2 = [this.InnerConditionalContent, this.InnerSequence, this.InnerExpression];
        for (const t7 of n2) {
          const e4 = this.BeginRule(), n3 = this.ParseObject(t7);
          if (n3) {
            if (null !== this.Peek(this.Spaced(this.String("}")))) return this.SucceedRule(e4, n3);
            this.FailRule(e4);
          } else this.FailRule(e4);
        }
        return null;
      }, this.InnerExpression = () => {
        const t6 = this.Parse(this.Expression);
        return t6 && (t6.outputWhenComplete = true), t6;
      }, this.IdentifierWithMetadata = () => {
        const t6 = this.Identifier();
        return null === t6 ? null : new ut(t6);
      }, this.Identifier = () => {
        const t6 = this.ParseCharactersFromCharSet(this.identifierCharSet);
        if (null === t6) return null;
        let e3 = true;
        for (let n2 of t6) if (!(n2 >= "0" && n2 <= "9")) {
          e3 = false;
          break;
        }
        return e3 ? null : t6;
      }, this._sequenceTypeSymbols = new $("!&~$"), this.InnerSequence = () => {
        this.Whitespace();
        let t6 = bt.Stopping;
        const e3 = this.Parse(this.SequenceTypeAnnotation);
        null !== e3 && (t6 = e3);
        const n2 = this.Parse(this.InnerSequenceObjects);
        return null === n2 || n2.length <= 1 ? null : new wt(n2, t6);
      }, this.SequenceTypeAnnotation = () => {
        let t6 = this.Parse(this.SequenceTypeSymbolAnnotation);
        if (null === t6 && (t6 = this.Parse(this.SequenceTypeWordAnnotation)), null === t6) return null;
        switch (t6) {
          case bt.Once:
          case bt.Cycle:
          case bt.Stopping:
          case bt.Shuffle:
          case bt.Shuffle | bt.Stopping:
          case bt.Shuffle | bt.Once:
            break;
          default:
            return this.Error(`Sequence type combination not supported: ${t6}`), bt.Stopping;
        }
        return t6;
      }, this.SequenceTypeSymbolAnnotation = () => {
        null === this._sequenceTypeSymbols && (this._sequenceTypeSymbols = new $("!&~$ "));
        let t6 = 0;
        const e3 = this.ParseCharactersFromCharSet(this._sequenceTypeSymbols);
        if (null === e3) return null;
        for (const n2 of e3) switch (n2) {
          case "!":
            t6 |= bt.Once;
            break;
          case "&":
            t6 |= bt.Cycle;
            break;
          case "~":
            t6 |= bt.Shuffle;
            break;
          case "$":
            t6 |= bt.Stopping;
        }
        return 0 === t6 ? null : t6;
      }, this.SequenceTypeWordAnnotation = () => {
        const t6 = this.Interleave(this.SequenceTypeSingleWord, this.Exclude(this.Whitespace));
        if (null === t6 || 0 === t6.length) return null;
        if (null === this.ParseString(":")) return null;
        let e3 = 0;
        for (const n2 of t6) e3 |= n2;
        return e3;
      }, this.SequenceTypeSingleWord = () => {
        let t6 = null;
        const e3 = this.Parse(this.IdentifierWithMetadata);
        if (null !== e3) switch (e3.name) {
          case "once":
            t6 = bt.Once;
            break;
          case "cycle":
            t6 = bt.Cycle;
            break;
          case "shuffle":
            t6 = bt.Shuffle;
            break;
          case "stopping":
            t6 = bt.Stopping;
        }
        return null === t6 ? null : t6;
      }, this.InnerSequenceObjects = () => {
        let t6 = null;
        return t6 = null !== this.Parse(this.Newline) ? this.Parse(this.InnerMultilineSequenceObjects) : this.Parse(this.InnerInlineSequenceObjects), t6;
      }, this.InnerInlineSequenceObjects = () => {
        const t6 = this.Interleave(this.Optional(this.MixedTextAndLogic), this.String("|"), null, false);
        if (null === t6) return null;
        const e3 = [];
        let n2 = false;
        for (const i2 of t6) if ("|" === i2) n2 || e3.push(new dt()), n2 = false;
        else {
          const t7 = i2;
          null === t7 ? this.Error(`Expected content, but got ${i2} (this is an ink compiler bug!)`) : e3.push(new dt(t7)), n2 = true;
        }
        return n2 || e3.push(new dt()), e3;
      }, this.InnerMultilineSequenceObjects = () => {
        this.MultilineWhitespace();
        const t6 = this.OneOrMore(this.SingleMultilineSequenceElement);
        return null === t6 ? null : t6;
      }, this.SingleMultilineSequenceElement = () => {
        if (this.Whitespace(), null !== this.ParseString("->")) return null;
        if (null === this.ParseString("-")) return null;
        this.Whitespace();
        const t6 = this.StatementsAtLevel(Gt.InnerBlock);
        return null === t6 ? this.MultilineWhitespace() : t6.unshift(new it("\n")), new dt(t6);
      }, this._statementRulesAtLevel = [], this._statementBreakRulesAtLevel = [], this.StatementsAtLevel = (t6) => {
        if (t6 === Gt.InnerBlock) {
          null !== this.Parse(this.GatherDashes) && this.Error("You can't use a gather (the dashes) within the { curly braces } context. For multi-line sequences and conditions, you should only use one dash.");
        }
        return this.Interleave(this.Optional(this.MultilineWhitespace), (() => this.StatementAtLevel(t6)), (() => this.StatementsBreakForLevel(t6)));
      }, this.StatementAtLevel = (t6) => {
        const e3 = this._statementRulesAtLevel[t6], n2 = this.OneOf(e3);
        return t6 === Gt.Top && n2 instanceof lt && this.Error("should not have return statement outside of a knot"), n2;
      }, this.StatementsBreakForLevel = (t6) => {
        this.Whitespace();
        const e3 = this._statementBreakRulesAtLevel[t6], n2 = this.OneOf(e3);
        return null === n2 ? null : n2;
      }, this.GenerateStatementLevelRules = () => {
        const t6 = Object.values(Gt);
        this._statementRulesAtLevel = "f".repeat(t6.length).split("f").map((() => [])), this._statementBreakRulesAtLevel = "f".repeat(t6.length).split("f").map((() => []));
        for (const e3 of t6) {
          const t7 = [], n2 = [];
          t7.push(this.Line(this.MultiDivert)), e3 >= Gt.Top && t7.push(this.KnotDefinition), t7.push(this.Line(this.Choice)), t7.push(this.Line(this.AuthorWarning)), e3 > Gt.InnerBlock && t7.push(this.Gather), e3 >= Gt.Knot && t7.push(this.StitchDefinition), t7.push(this.Line(this.ListDeclaration)), t7.push(this.Line(this.VariableDeclaration)), t7.push(this.Line(this.ConstDeclaration)), t7.push(this.Line(this.ExternalDeclaration)), t7.push(this.Line(this.IncludeStatement)), t7.push(this.LogicLine), t7.push(this.LineOfMixedTextAndLogic), e3 <= Gt.Knot && n2.push(this.KnotDeclaration), e3 <= Gt.Stitch && n2.push(this.StitchDeclaration), e3 <= Gt.InnerBlock && (n2.push(this.ParseDashNotArrow), n2.push(this.String("}"))), this._statementRulesAtLevel[e3] = t7, this._statementBreakRulesAtLevel[e3] = n2;
        }
      }, this.SkipToNextLine = () => (this.ParseUntilCharactersFromString("\n\r"), this.ParseNewline(), Q), this.Line = (t6) => () => {
        const e3 = this.ParseObject(t6);
        return null === e3 ? null : (this.Expect(this.EndOfLine, "end of line", this.SkipToNextLine), e3);
      }, this.StartTag = () => {
        if (this.Whitespace(), null === this.ParseString("#")) return null;
        this.parsingStringExpression && this.Error("Tags aren't allowed inside of strings. Please use \\# if you want a hash symbol.");
        let t6 = null;
        if (this.tagActive) {
          let e3 = new dt();
          e3.AddContent(new ae(false)), e3.AddContent(new ae(true)), t6 = e3;
        } else t6 = new ae(true);
        return this.tagActive = true, this.Whitespace(), t6;
      }, this._inlineWhitespaceChars = new $(" 	"), this.EndOfLine = () => this.OneOf([this.Newline, this.EndOfFile]), this.Newline = () => {
        this.Whitespace();
        return null !== this.ParseNewline() ? Q : null;
      }, this.EndOfFile = () => (this.Whitespace(), this.endOfInput ? Q : null), this.MultilineWhitespace = () => {
        let t6 = this.OneOrMore(this.Newline);
        if (null === t6) return null;
        return t6.length >= 1 ? Q : null;
      }, this.Whitespace = () => null !== this.ParseCharactersFromCharSet(this._inlineWhitespaceChars) ? Q : null, this.Spaced = (t6) => () => {
        this.Whitespace();
        const e3 = this.ParseObject(t6);
        return null === e3 ? null : (this.Whitespace(), e3);
      }, this.AnyWhitespace = () => {
        let t6 = false;
        for (; null !== this.OneOf([this.Whitespace, this.MultilineWhitespace]); ) t6 = true;
        return t6 ? Q : null;
      }, this.MultiSpaced = (t6) => () => {
        this.AnyWhitespace();
        const e3 = this.ParseObject(t6);
        return null === e3 ? null : (this.AnyWhitespace(), e3);
      }, this._filename = null, this._externalErrorHandler = null, this._fileHandler = null, this._filename = s2, this.RegisterExpressionOperators(), this.GenerateStatementLevelRules(), this.errorHandler = this.OnStringParserError, this._externalErrorHandler = a2, this._fileHandler = null === l2 ? new oe() : l2, null === o2) {
        if (this._rootParser = this, this._openFilenames = [], null !== this._filename) {
          const t6 = this.fileHandler.ResolveInkFilename(this._filename);
          this._openFilenames.push(t6);
        }
      } else this._rootParser = o2;
    }
    PreProcessInputString(t5) {
      return new et(t5).Process();
    }
    get parsingStringExpression() {
      return this.GetFlag(Number(Nt.ParsingString));
    }
    set parsingStringExpression(t5) {
      this.SetFlag(Number(Nt.ParsingString), t5);
    }
    get tagActive() {
      return this.GetFlag(Number(Nt.TagActive));
    }
    set tagActive(t5) {
      this.SetFlag(Number(Nt.TagActive), t5);
    }
    get identifierCharSet() {
      return null === this._identifierCharSet && ((this._identifierCharSet = new $()).AddRange("A", "Z").AddRange("a", "z").AddRange("0", "9").Add("_"), this.ExtendIdentifierCharacterRanges(this._identifierCharSet)), this._identifierCharSet;
    }
    EndTagIfNecessary(t5) {
      this.tagActive && (null != t5 && (t5 instanceof dt ? t5.AddContent(new ae(false)) : t5.push(new ae(false))), this.tagActive = false);
    }
  };
  le.LatinBasic = q.Define("A", "z", new $().AddRange("[", "`")), le.LatinExtendedA = q.Define("\u0100", "\u017F"), le.LatinExtendedB = q.Define("\u0180", "\u024F"), le.Greek = q.Define("\u0370", "\u03FF", new $().AddRange("\u0378", "\u0385").AddCharacters("\u0374\u0375\u0378\u0387\u038B\u038D\u03A2")), le.Cyrillic = q.Define("\u0400", "\u04FF", new $().AddRange("\u0482", "\u0489")), le.Armenian = q.Define("\u0530", "\u058F", new $().AddCharacters("\u0530").AddRange("\u0557", "\u0560").AddRange("\u0588", "\u058E")), le.Hebrew = q.Define("\u0590", "\u05FF", new $()), le.Arabic = q.Define("\u0600", "\u06FF", new $()), le.Korean = q.Define("\uAC00", "\uD7AF", new $()), le.Latin1Supplement = q.Define("\x80", "\xFF", new $()), le.Chinese = q.Define("\u4E00", "\u9FFF", new $()), le.ListAllCharacterRanges = () => [le.LatinBasic, le.LatinExtendedA, le.LatinExtendedB, le.Arabic, le.Armenian, le.Cyrillic, le.Greek, le.Hebrew, le.Korean, le.Latin1Supplement, le.Chinese];
  var ue = class {
    get errors() {
      return this._errors;
    }
    get warnings() {
      return this._warnings;
    }
    get authorMessages() {
      return this._authorMessages;
    }
    get inputString() {
      return this._inputString;
    }
    get options() {
      return this._options;
    }
    get parsedStory() {
      if (!this._parsedStory) throw new Error();
      return this._parsedStory;
    }
    get runtimeStory() {
      if (!this._runtimeStory) throw new Error("Compilation failed.");
      return this._runtimeStory;
    }
    get parser() {
      if (!this._parser) throw new Error();
      return this._parser;
    }
    get debugSourceRanges() {
      return this._debugSourceRanges;
    }
    constructor(i2) {
      let s2 = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : null;
      this._errors = [], this._warnings = [], this._authorMessages = [], this._parsedStory = null, this._runtimeStory = null, this._parser = null, this._debugSourceRanges = [], this.Compile = () => (this._parser = new le(this.inputString, this.options.sourceFilename || null, this.OnError, null, this.options.fileHandler), this._parsedStory = this.parser.ParseStory(), 0 === this.errors.length ? (this.parsedStory.countAllVisits = this.options.countAllVisits, this._runtimeStory = this.parsedStory.ExportRuntime(this.OnError)) : this._runtimeStory = null, this.runtimeStory), this.RetrieveDebugSourceForLatestContent = () => {
        var t5;
        for (const n2 of this.runtimeStory.state.outputStream) {
          const i3 = r(n2, O);
          if (null !== i3) {
            const n3 = new e((null === (t5 = i3.value) || void 0 === t5 ? void 0 : t5.length) || 0, i3.debugMetadata, i3.value || "unknown");
            this.debugSourceRanges.push(n3);
          }
        }
      }, this.GenerateStats = () => null === this._parsedStory ? null : (function(t5) {
        let e2 = t5.FindAll(it)(), n2 = 0;
        for (const t6 of e2) {
          let e3 = 0, i4 = true;
          for (const n3 of t6.text) " " == n3 || "	" == n3 || "\n" == n3 || "\r" == n3 ? i4 = true : i4 && (e3++, i4 = false);
          n2 += e3;
        }
        const i3 = t5.FindAll(jt)(), r2 = t5.FindAll($t)(), s3 = t5.FindAll(X)(), a2 = t5.FindAll(at)(((t6) => null != t6.debugMetadata)), o2 = t5.FindAll(vt)();
        return { words: n2, knots: i3.length, functions: i3.filter(((t6) => t6.isFunction)).length, stitches: r2.length, gathers: a2.length, diverts: o2.length - 1, choices: s3.length };
      })(this._parsedStory), this.DebugMetadataForContentAtOffset = (t5) => {
        let e2 = 0, n2 = null;
        for (const i3 of this.debugSourceRanges) {
          if (null !== i3.debugMetadata && (n2 = i3.debugMetadata), t5 >= e2 && t5 < e2 + i3.length) return n2;
          e2 += i3.length;
        }
        return null;
      }, this.OnError = (t5, e2) => {
        switch (e2) {
          case n.Author:
            this._authorMessages.push(t5);
            break;
          case n.Warning:
            this._warnings.push(t5);
            break;
          case n.Error:
            this._errors.push(t5);
        }
        null !== this.options.errorHandler && this.options.errorHandler(t5, e2);
      }, this._inputString = i2, this._options = s2 || new t();
    }
  };

  // src/lib/pronounForms.ts
  var ROLE_ORDER = [
    "subject",
    "object",
    "possessive",
    "possessivePronoun",
    "reflexive"
  ];
  function set(subject, object, possessive, possessivePronoun, reflexive) {
    return { subject, object, possessive, possessivePronoun, reflexive };
  }
  var PRONOUN_SETS = [
    { id: "she/her", forms: set("she", "her", "her", "hers", "herself") },
    { id: "he/him", forms: set("he", "him", "his", "his", "himself") },
    { id: "they/them", forms: set("they", "them", "their", "theirs", "themself") },
    { id: "it/its", forms: set("it", "it", "its", "its", "itself") },
    { id: "xe/xem", forms: set("xe", "xem", "xyr", "xyrs", "xemself") },
    { id: "ze/hir", forms: set("ze", "hir", "hir", "hirs", "hirself") },
    { id: "ze/zir", forms: set("ze", "zir", "zir", "zirs", "zirself") },
    { id: "ey/em", forms: set("ey", "em", "eir", "eirs", "emself") },
    { id: "fae/faer", forms: set("fae", "faer", "faer", "faers", "faerself") },
    { id: "ve/ver", forms: set("ve", "ver", "vis", "vis", "verself") },
    { id: "e/em", forms: set("e", "em", "eir", "eirs", "emself") },
    { id: "per/per", forms: set("per", "per", "per", "pers", "perself") }
  ];
  var NEUTRAL_FORMS = PRONOUN_SETS[2].forms;
  var NAME_MAX_CHARS = 32;
  var PRONOUNS_MAX_CHARS = 64;
  var PRONOUN_FORM_MAX_CHARS = 16;
  var PRONOUN_MAX_FORMS = 10;
  var NAME_RE = /^[\p{Alphabetic}][\p{Alphabetic}̀-ͯ '’.\-]*$/u;
  var FORM_RE = /^[\p{Alphabetic}̀-ͯ'’\-]+$/u;
  function nameProblem(raw) {
    const value = raw.trim();
    if (value.length === 0) return "is empty";
    if ([...value].length > NAME_MAX_CHARS) return `is longer than ${NAME_MAX_CHARS} characters`;
    if (!NAME_RE.test(value)) {
      return "may only contain letters, spaces, apostrophes, hyphens and periods, and must start with a letter";
    }
    return null;
  }
  function splitForms(raw) {
    return raw.split("/").map((t5) => t5.trim().toLowerCase()).filter((t5) => t5.length > 0);
  }
  function pronounsShapeProblem(raw) {
    const value = raw.trim();
    if (value.length === 0) return "is empty";
    if ([...value].length > PRONOUNS_MAX_CHARS) return `is longer than ${PRONOUNS_MAX_CHARS} characters`;
    const forms = splitForms(value);
    if (forms.length === 0) return "has no pronouns";
    if (forms.length > PRONOUN_MAX_FORMS) return `has more than ${PRONOUN_MAX_FORMS} forms`;
    for (const f2 of forms) {
      if ([...f2].length > PRONOUN_FORM_MAX_CHARS) {
        return `form "${f2}" is longer than ${PRONOUN_FORM_MAX_CHARS} characters`;
      }
      if (!FORM_RE.test(f2)) {
        return `form "${f2}" may only contain letters, apostrophes and hyphens (separate forms with /)`;
      }
    }
    return null;
  }
  function parsePronouns(raw) {
    if (raw === null || raw === void 0 || raw.trim() === "") {
      return { forms: NEUTRAL_FORMS, source: "none" };
    }
    const shape = pronounsShapeProblem(raw);
    if (shape) return { forms: NEUTRAL_FORMS, source: "fallback", problem: `pronouns ${shape}` };
    const forms = splitForms(raw);
    if (forms.length === 5) {
      const [subject, object, possessive, possessivePronoun, reflexive] = forms;
      return { forms: set(subject, object, possessive, possessivePronoun, reflexive), source: "full" };
    }
    if (forms.length >= 2) {
      const pair = PRONOUN_SETS.find((s2) => s2.forms.subject === forms[0] && s2.forms.object === forms[1]);
      if (pair) return { forms: pair.forms, source: "set" };
    }
    const bySubject = PRONOUN_SETS.find((s2) => s2.forms.subject === forms[0]);
    if (bySubject) return { forms: bySubject.forms, source: "set" };
    return {
      forms: NEUTRAL_FORMS,
      source: "fallback",
      problem: `pronouns "${raw.trim()}" is not a built-in set \u2014 write all five forms: subject/object/possessive/possessive pronoun/reflexive (e.g. "xe/xem/xyr/xyrs/xemself")`
    };
  }
  var NAME_KEYS = ["first_name", "last_name"];
  var ROLE_PRIORITY = [
    "possessive",
    "subject",
    "object",
    "possessivePronoun",
    "reflexive"
  ];
  function buildPronounKeys() {
    const rolesByWord = /* @__PURE__ */ new Map();
    for (const { forms } of PRONOUN_SETS) {
      for (const role of ROLE_ORDER) {
        const word = forms[role];
        if (!rolesByWord.has(word)) rolesByWord.set(word, /* @__PURE__ */ new Set());
        rolesByWord.get(word).add(role);
      }
    }
    const keys = /* @__PURE__ */ new Map();
    for (const [word, roles] of rolesByWord) {
      const role = ROLE_PRIORITY.find((r2) => roles.has(r2));
      keys.set(word, role);
    }
    keys.set("themselves", "reflexive");
    return keys;
  }
  var PRONOUN_KEYS = buildPronounKeys();
  function allSlotWordKeys() {
    return [...NAME_KEYS, ...PRONOUN_KEYS.keys()];
  }
  function parseSlotWordKey(key) {
    if (NAME_KEYS.includes(key)) {
      return { base: key, kind: "name", keyCase: "lower" };
    }
    const lower = key.toLowerCase();
    const role = PRONOUN_KEYS.get(lower);
    if (!role) return null;
    let keyCase;
    if (key === lower) keyCase = "lower";
    else if (key === lower.charAt(0).toUpperCase() + lower.slice(1)) keyCase = "capitalized";
    else if (key === key.toUpperCase() && key.length > 1) keyCase = "upper";
    else return null;
    return { base: lower, kind: "pronoun", role, keyCase };
  }
  function suggestSlotWordKey(key) {
    const lower = key.toLowerCase();
    let best = null;
    let bestDist = 3;
    for (const candidate of allSlotWordKeys()) {
      const d2 = editDistance(lower, candidate);
      if (d2 < bestDist) {
        best = candidate;
        bestDist = d2;
      }
    }
    return best;
  }
  function editDistance(a2, b2) {
    const dp = Array.from({ length: b2.length + 1 }, (_2, j2) => j2);
    for (let i2 = 1; i2 <= a2.length; i2++) {
      let prev = dp[0];
      dp[0] = i2;
      for (let j2 = 1; j2 <= b2.length; j2++) {
        const tmp = dp[j2];
        dp[j2] = Math.min(dp[j2] + 1, dp[j2 - 1] + 1, prev + (a2[i2 - 1] === b2[j2 - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return dp[b2.length];
  }
  function applyCase(word, keyCase) {
    if (keyCase === "upper") return word.toUpperCase();
    if (keyCase === "capitalized") return word.charAt(0).toUpperCase() + word.slice(1);
    return word;
  }
  function usableName(raw) {
    if (typeof raw !== "string") return null;
    return nameProblem(raw) === null ? raw.trim() : null;
  }
  function resolveSlotWord(identity, key) {
    const parsed = parseSlotWordKey(key);
    if (!parsed) return "";
    if (parsed.kind === "name") {
      const own = parsed.base === "first_name" ? identity.firstName : identity.lastName;
      return usableName(own) ?? identity.displayName;
    }
    const forms = parsePronouns(identity.pronouns).forms;
    return applyCase(forms[parsed.role], parsed.keyCase);
  }
  var SLOT_WORD_EXTERNAL = "_agentic_slot_word";
  var PLAYER_OWNER = "player";

  // src/lib/inkTagRegistry.ts
  var TAG_REGISTRY = {
    // ---- Dialogue & scene (sticky) ----
    speaker: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Which character slot speaks the generated dialogue"
    },
    type: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["conversation", "monologue"] },
      status: "implemented",
      since: "2.0",
      doc: "Dialogue mode for the scene (conversation rendering is frozen; alternatives ship as explicit opt-in)"
    },
    max_exchanges: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "compound", pattern: "N | infinite" },
      status: "implemented",
      since: "2.0",
      doc: "Exchanges before choices appear; 0 = speak once then stop"
    },
    max_statements: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "number", integer: true, min: 1, max: 30 },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: total statements for the beat (default 5; capped at 30). With # mark: lines and no tag, one statement per mark. Marks share the count: verbatim marks take exactly one, pinned marks ([statements: N]) take N, the rest is spread evenly with extras going to earlier marks"
    },
    max_interrupts: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "number", integer: true, min: 0 },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: how many times the player may interject (default 0 \u2014 no Interject box at all). Each interjection runs the # on_interrupt: lane; spent budget hides the box again"
    },
    words: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "number", integer: true, min: 1 },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: soft target words per statement ('about N'); a # mark: [words: N] overrides it for that mark's statements. Absent \u2192 2\u20134 sentences per statement"
    },
    gap: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "compound", pattern: "preset  \u2014 or \u2014  N  (optionally followed by locked)" },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: the wait between statements \u2014 a duration preset (very_short \u2026 marathon: the player's Settings \u2192 You \u2192 Timers range, a fresh draw per wait; the recommended form) or plain seconds when the story needs an exact time \u2192 the speech auto-plays with no tap (a gate: the next statement plays once the gap has elapsed AND it has been generated). A tap never hurries it (`locked` is accepted and adds nothing). After the last statement a monologue riding a `...` (the usual shape \u2014 always write it) waits for a tap, so the final line can be read; to cut a speech off on purpose (someone barges in), put a # timer: N -> knot on the monologue knot. Each wait runs as a standard story timer \u2014 the usual timer widget, styled by the # timer_* tags; # timer_visible: false hides it. Absent \u2192 tap-to-continue. A # mark: [hold: N] replaces the gap before that mark's first statement"
    },
    show_choices: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["always", "after_max", "never"] },
      status: "implemented",
      since: "2.0",
      doc: "When Ink choices become visible during a conversation"
    },
    input: {
      lifecycle: "sticky",
      clearedBy: "knot",
      // "wheel_only" added in 1.2 (additive enum growth): wheel selection only,
      // free text hidden. Forces the wheel on even for text-mode users —
      // otherwise they would soft-lock with no input surface at all.
      value: { kind: "enum", values: ["blocked", "open", "wheel_only"] },
      status: "implemented",
      since: "2.0",
      doc: "Input availability: blocked, open, or wheel_only (wheel selection only; free text hidden; forces the wheel regardless of ui.input_method)"
    },
    room: {
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      array: true,
      value: { kind: "comma-list" },
      status: "implemented",
      since: "2.0",
      doc: "Characters present in the scene; tokens may come from $var$s, empties dropped"
    },
    addressing: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["locked"] },
      status: "implemented",
      since: "2.0",
      doc: "Hide the recipient selector for scripted moments"
    },
    interjections: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["on", "off"] },
      status: "implemented",
      since: "2.0",
      doc: "Bystander interjections (enum, not a boolean; default on for 2+ character scenes)"
    },
    // ---- Memory (sticky unless noted) ----
    no_memory: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Skip memory storage AND retrieval (cutscenes/flashbacks) \u2261 memory_scope: none + memory_store: off"
    },
    memory_scope: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["open", "horizon", "story", "story_open", "none"] },
      status: "implemented",
      since: "2.0",
      doc: "Scene override of recall scope (default: _memory_scope VAR, else open)"
    },
    memory_store: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["off"] },
      status: "implemented",
      since: "2.0",
      doc: "Scene is not stored to memory; recall still works"
    },
    memory_horizon: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Write a playthrough-boundary signpost to all memory stores (fires once; place on a terminal knot)"
    },
    memory_event: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Authored salient memory in third person, dual-written to the story store and every character in # room: \u2014 place at victories/endings/climaxes; suppressed by # no_memory: / # memory_store: off"
    },
    memory_recall: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Pull a big memory into this beat: reserved values 'event' (the single latest authored # memory_event: note, pinned VERBATIM next to the scene direction), 'outcome' (latest ending/summary, compacted into character voice), 'random' (one random salient memory); anything else is a semantic query that only salient frames can anchor (scope limited by # memory_scope: \u2014 story = this story, open = any story)"
    },
    no_image_context: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Suppress the current image description from dialogue prompts"
    },
    // ---- Flow & beats (per-beat) ----
    beat: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Direction for one generated dialogue beat"
    },
    goal: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Conversation goal; goal detection scores progress toward it"
    },
    goal_choice: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "[Choice Text]" },
      status: "implemented",
      since: "2.0",
      doc: "Choice text revealed when the goal is reached"
    },
    after_exchanges: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "N -> knot_name" },
      status: "implemented",
      since: "2.0",
      doc: "Auto-divert after N exchanges"
    },
    exchanges_aware: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: `Tell the character, privately, how many tries the player has left in this conversation (from # max_exchanges: and # after_exchanges:), so the beat can make the count matter ("clock's ticking \u2014 one more shot"). The character only voices it when the beat says to. Ignored for infinite conversations`
    },
    on_reply: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "enum", values: ["decide"] },
      status: "implemented",
      since: "2.0",
      doc: "Conversation: classify every line the player sends against this beat's # option: lines BEFORE the character answers. Each # option: is a goal the story is listening for. A winning option with `-> stitch` plays that stitch as the answer (its stats, media and beat); when the stitch diverts back to the conversation's own stitch the conversation RESUMES \u2014 no new opening line, the reply count carries on \u2014 so the player feels one continuous talk. A target in another knot leaves the conversation. A line that meets no goal (or an option with no divert) gets the character's ordinary reply"
    },
    input_var: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Ink VAR that also receives the player's next typed input in this scene (raw text; one capture per tag) \u2014 branch on it or feed it to $var$-expandable tags"
    },
    // ---- Monologue outline (per-beat; Agentic Ink 1.8) ----
    mark: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "compound", pattern: 'direction [words: N, statements: N, hold: N]  \u2014 or \u2014  "verbatim line" [hold: N]' },
      status: "implemented",
      since: "2.0",
      doc: "One mark the monologue must hit, in document order (theater: hit your marks). Repeatable \u2014 the lines accumulate for the beat and the speech covers them in sequence. A value wrapped in double quotes is printed verbatim as exactly one statement; the LLM writes into and out of it. Only a TRAILING [key: value, \u2026] with the keys words / statements (pin this mark's share) / hold (seconds before this mark's first statement) is an override \u2014 any other bracket text, e.g. [[emphasis]], stays part of the mark"
    },
    _marks: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "compound", pattern: "direction [key: value, \u2026]" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # mark: tags in one beat"
    },
    on_goal: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "divert" },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: divert taken when a player interjection is judged to meet the beat's # goal: (the judge runs before the # on_interrupt: lane). Without # goal: it never fires"
    },
    on_interrupt: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "compound", pattern: 'decide  \u2014 or \u2014  -> knot  \u2014 or \u2014  "verbatim reply"  \u2014 or \u2014  direction for the reply' },
      status: "implemented",
      since: "2.0",
      doc: "Monologue: what a player interjection does (needs # max_interrupts: > 0). `decide` classifies the interjection against this beat's # option: lines and takes the winning option's divert; no verdict \u2192 the character acknowledges and the speech resumes (never a soft lock). `-> knot` leaves the monologue unconditionally. A double-quoted value is printed as the reply with no LLM call. Any other text directs the generated acknowledgment. Absent \u2192 a brief in-character acknowledgment, then the speech resumes"
    },
    // ---- Stats & scoring (per-beat) ----
    stat: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "slot, stat_name, <delta>" },
      status: "implemented",
      since: "2.0",
      doc: "Apply a stat delta via the Bridge API. Order: character SLOT first, then the stat name, then the delta. Delta grammar ('+'|'-'|'=')(N | NdM | ran(a,b)). stat_name may be a built-in (standing/willing, both \u2212100\u2026100) or any custom name you invent (e.g. drunkenness), stored on the character and floored at 0. Same name as the stat() reader function (tag writes, function reads)."
    },
    _stats: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "compound", pattern: "slot, stat_name, <delta>" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # stat: tags in one beat"
    },
    llm_scoring: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Score the conversation once at its end"
    },
    score_hints: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Guidance for the scoring judge"
    },
    score_var: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Ink variable receiving the points score"
    },
    score_range: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "min-max" },
      status: "implemented",
      since: "2.0",
      doc: "Score bounds, e.g. 0-10"
    },
    standing_target: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Character slot receiving a judged standing delta at conversation end \u2014 separate from the points score, clamped to -5..+5, applied through the same pipeline as # stat:"
    },
    trait_observer: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Character slot that observes traits during scoring"
    },
    score_hidden: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Hide the score change from the player"
    },
    score_label: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Player-visible label for the score change"
    },
    // ---- Decisions (LLM classifier — per-beat) ----
    decide: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "LLM classifier: pick the best-matching # option: for this (usually $var$-expanded) input, then jump to that option's `-> knot` divert. Pair with one or more # option: lines. Add # decide_var: to also record the chosen label. Author on a tags-only logic knot that ends in a fallback divert \u2014 that divert is the no-verdict lane: empty input, an unparseable response, a timeout, or an LLM error all decline to jump (never a guessed option)"
    },
    decide_var: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Optional Ink VAR that records the label # decide: chose (for counting/display/reuse). Omit for the pure divert-routing case"
    },
    option: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "label, description  \u2014 or \u2014  label, description -> knot" },
      status: "implemented",
      since: "2.0",
      doc: "A labeled choice for # decide: (or for a conversation's # on_reply: decide / a monologue's # on_interrupt: decide). First comma-field is the label; the rest is the description that guides the LLM; an optional trailing `-> knot` is where the classifier jumps if this option wins. Repeatable \u2014 multiple # option: lines accumulate for one classification"
    },
    _options: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "compound", pattern: "label, description -> knot" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # option: tags in one beat"
    },
    // ---- Media (sticky selector + per-beat cycle directives) ----
    media: {
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: `Semantic media search / file selector. Dual door with the media() function. File form needs a supported extension (images png/jpg/jpeg/webp/gif/bmp/avif, video mp4/webm/mov); a named file that is missing, can't be decoded on this OS, or has an unsupported extension (svg/tiff/heic/jxl/mkv/\u2026) shows a "Can't find" / "Can't decode" notice where the media would be; anything else is a semantic description. A bare file name is looked up in the speaker's scope first \u2014 worn outfit layer + story media, then the whole character + story media, then every loaded folder (shown with a "found outside scope" warning); duplicates in one tier prefer the exact-case spelling, then the more specific folder. A path with / is exact and literal: relative to the story folder (media/ is never implied \u2014 evidence/letter.png names the story's evidence/ folder, media/evidence/letter.png its media/evidence/ folder), then to the speaker's (or # media_from: slot's) character folder \u2014 never an ends-with match. Story media is every image/video anywhere in the story folder except its characters/ cast and the root thumbnail`
    },
    shot: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Pick the closest image from the speaker's worn outfit folder (their character folder when no outfit is worn) by comparing image captions with the local text-embedding model; an image without a caption is matched by its file name. The chat model picks only when the embedding model is unavailable. With a value: match that visual hint now. Bare / empty: match the moment automatically \u2014 a speaking beat defers and matches the character's just-generated line (tone/intensity), a non-speaking beat matches the beat text. There is no minimum score: the closest image is shown even when none fits well. The current image stays only when there is nothing to pick from or the pick fails. Runs after # media: on the same step, so the shot's image replaces that one"
    },
    media_per_line: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Every line a character speaks in this knot \u2014 the beat's opening line, each reply, interjections \u2014 re-picks the image to match the speaker's reaction: the reply's expression and private thought (the spoken line when those are missing) matched against image captions, the same matcher as a bare # shot: (no LLM call unless the embedding model is unavailable). The pool is the knot's # media: search playlist when there is one (30 hits unless # media_count: says otherwise, kept in CLIP order with no ranker call), else the speaker's worn outfit layer, else their character folder. There is no minimum score: the closest image is shown even when none fits well, and the current image stays only when there is nothing to pick from or the pick fails. A line superseded mid-reply never swaps late. The player's lines and monologue statements don't re-pick"
    },
    media_next: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "flag" },
      status: "implemented",
      since: "2.0",
      doc: "Advance the media playlist (per-beat despite the media_ prefix \u2014 NOT consumed by the media() handler). Dual door with media_next(). With no active playlist, builds one from the speaker's active outfit layer folder, broadening to character + story media when that folder is empty"
    },
    media_prev: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "flag" },
      status: "implemented",
      since: "2.0",
      doc: "Rewind the media playlist (per-beat despite the media_ prefix). Dual door with media_prev()"
    },
    media_random: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "flag" },
      status: "implemented",
      since: "2.0",
      doc: "Show a RANDOM item from the media playlist, avoiding an immediate repeat when the pool holds 2+ items (per-beat despite the media_ prefix \u2014 NOT consumed by the media() handler). Dual door with media_random(). Draws from whatever pool is active \u2014 a # media: search's valid hits, or, when none exists (or right after an # outfit_transition), the speaker's outfit-layer folder rebuilt on demand, broadening to character + story media when that folder is empty"
    },
    // ---- Media options (companion tags consumed by the media() handler) ----
    media_transition: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "transition",
      value: { kind: "enum", values: ["fade", "slide_left", "slide_right", "slide_up", "slide_down"] },
      status: "implemented",
      since: "2.0",
      doc: "Transition into the new media"
    },
    media_effect: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "effect",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Visual effect on the media, as a list of presets separated by spaces or commas, each with an optional strength in parentheses: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (sepia(0.8), blur(3px), grayscale(1), brightness(1.3), contrast(1.5), invert(1), saturate(2)); blur takes a pixel length (unitless = px), the others a number or percentage. Effects stack in the written order \u2014 `grayscale blur(1px)` is the black-and-white, slightly soft flashback look. Unknown names and unreadable strengths are dropped with a Transparency warning"
    },
    media_loop: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "loop",
      value: { kind: "compound", pattern: "true | false | N" },
      status: "implemented",
      since: "2.0",
      doc: "Loop video playback (boolean or count)"
    },
    media_start: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "start",
      value: { kind: "compound", pattern: "m:ss" },
      status: "implemented",
      since: "2.0",
      doc: "Video start time"
    },
    media_end: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "end",
      value: { kind: "compound", pattern: "m:ss" },
      status: "implemented",
      since: "2.0",
      doc: "Video end time"
    },
    media_persistent: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "persistent",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Persistence mode toggle: true = media survives knot changes, false = restore the default clear-on-knot-change. While on, a description search that finds nothing keeps the current picture instead of showing the placeholder. Works standalone or alongside a media fire; clear_media() blanks the screen without changing the mode"
    },
    media_threshold: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "threshold",
      value: { kind: "number", min: 0, max: 1 },
      status: "implemented",
      since: "2.0",
      doc: "Minimum raw CLIP cosine similarity to accept a match (no default; realistic values ~0.15\u20130.35). A pick below it counts as no match: the search broadens once to the wider scope (outfit layer \u2192 whole character) before showing the placeholder"
    },
    media_not: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      expandable: true,
      mediaOption: "not",
      value: { kind: "comma-list" },
      status: "implemented",
      since: "2.0",
      doc: "Exclusion terms for the media search"
    },
    media_from: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      expandable: true,
      mediaOption: "from",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Restrict the search: 'story' (the whole story folder minus its characters/ cast), a story-relative subfolder taken literally from the story root (media/nature, not nature, for files in media/nature/), or a slot name (that character's images). Also scopes a named file: a bare name is looked up in that scope first, and a slot name points a path's character step at that slot's character"
    },
    media_type: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "type",
      value: { kind: "enum", values: ["photo", "video", "any"] },
      status: "implemented",
      since: "2.0",
      doc: "Restrict media kind for both the search result and the media_next/media_prev/media_random pool: photo = images only; video = videos only, ranked by their .txt sidecar and filename (videos are not in the image index); any (default) = a search finds photos, cycling uses both. No match of the requested kind shows the placeholder with a Transparency warning, never the other kind. An explicit filename is never filtered"
    },
    media_fit: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "fit",
      value: { kind: "enum", values: ["contain", "cover"] },
      status: "implemented",
      since: "2.0",
      doc: "Fullscreen fit mode: contain (letterboxed, default) or cover (fill, may crop)"
    },
    media_generate: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      // Grammar revised boolean → enum on 2026-12-31, before the public 2.0.
      // No tag is NOT the same as `never`: an untagged search follows the
      // player's setting (off unless the player turns generation on).
      value: { kind: "enum", values: ["never", "fallback", "always"] },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: whether this search may generate its picture \u2014 never (search only), fallback (search first, generate when nothing matches) or always (generate from the description). Without the tag the player's setting decides; generation always needs the player's opt-in. Tag only \u2014 no function form"
    },
    // ---- Timers ----
    timer: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "compound", pattern: "name | N -> knot_name" },
      status: "implemented",
      since: "2.0",
      doc: "Start a named timer, or a passive gate that diverts when it expires (`# timer: short -> knot`; prefer a length preset \u2014 the player's Settings \u2192 You \u2192 Timers range \u2014 over plain seconds). Knot-scoped by default: leaving the creating knot silently retires it (see timer_scope)"
    },
    timer_idle: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "compound", pattern: "N -> knot_name" },
      status: "implemented",
      since: "2.0",
      doc: "Silence clock: diverts after a quiet spell (a length preset \u2014 the player's range \u2014 or N seconds). Resets to full when the player types in the input or while the character is generating/revealing a reply; pauses (holds its value) in hidden-UI mode; ignores wheel aiming, mouse moves, and taps. Stitch-scoped by default (timer_scope overrides); honors all timer_* appearance tags and state controls"
    },
    timer_scope: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["stitch", "knot", "story"] },
      status: "implemented",
      since: "2.0",
      doc: "Lifetime of timers created after this tag: auto-cancel silently on leaving the creating stitch/knot (default knot), or persist for the whole story. Passive gates are always knot-scoped; idle timers default to stitch scope"
    },
    timer_duration: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "seconds" },
      status: "implemented",
      since: "2.0",
      doc: "Timer length: a named preset (very_short, short, medium, long, very_long, marathon \u2014 each a player-set range in Settings \u2192 You \u2192 Timers, a fresh draw per start; the recommended form) or plain seconds for an exact, story-stated time"
    },
    timer_fail: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "divert" },
      status: "implemented",
      since: "2.0",
      doc: "Divert target when the timer expires"
    },
    timer_stop: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "flag" },
      status: "implemented",
      since: "2.0",
      doc: "Kill all timers. Dual door with the timer_stop() function"
    },
    timer_style: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["bar", "arc", "digital", "minimal", "hidden"] },
      status: "implemented",
      since: "2.0",
      doc: "Timer widget appearance"
    },
    timer_visible: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Show or hide the timer widget (including a monologue # gap: wait, which is a standard timer)"
    },
    timer_warning: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "seconds" },
      status: "implemented",
      since: "2.0",
      doc: "Seconds remaining at which the timer enters its warning state"
    },
    timer_urgency: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: {
        kind: "enum",
        values: ["none", "color_shift", "pulse", "heartbeat"],
        reservedValues: ["accelerate"]
      },
      status: "implemented",
      since: "2.0",
      doc: "Escalation effect as time runs out (accelerate is reserved, not built)"
    },
    timer_position: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["top", "bottom", "top_left", "top_right", "bottom_left", "bottom_right"] },
      status: "implemented",
      since: "2.0",
      doc: "Docked timer placement"
    },
    // ---- Metronome ----
    metronome_bpm: {
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      value: { kind: "number" },
      status: "implemented",
      since: "2.0",
      doc: "Metronome tempo; starts the metronome when set"
    },
    metronome_sound: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["click", "beep", "drum", "none"] },
      status: "implemented",
      since: "2.0",
      doc: "Metronome tick sound"
    },
    metronome_beats: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "number", integer: true },
      status: "implemented",
      since: "2.0",
      doc: "Stop the metronome after N beats"
    },
    metronome_duration: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "seconds" },
      status: "implemented",
      since: "2.0",
      doc: "Stop the metronome after N seconds"
    },
    metronome_stop: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "flag" },
      status: "implemented",
      since: "2.0",
      doc: "Stop the metronome. Dual door with the metronome_stop() function"
    },
    // ---- QTE config (sticky) ----
    qte_attempts: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "number", integer: true },
      status: "implemented",
      since: "2.0",
      doc: "Attempts allowed per QTE"
    },
    qte_time_penalty: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "seconds" },
      status: "implemented",
      since: "2.0",
      doc: "Seconds removed from the timer per failed attempt"
    },
    qte_fail_effect: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["none", "shake", "flash_red", "full"] },
      status: "implemented",
      since: "2.0",
      doc: "Screen feedback on a failed QTE attempt"
    },
    // ---- Audio ----
    sfx: {
      // NOTE: the old StoryTags comment claimed "per-beat, consumed", but sfx
      // has never been in PER_BEAT_TAGS nor prefix-cleared — it is sticky in
      // practice. Recorded as sticky to keep 1.0 behavior identical.
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Play a sound file, its path literal from the story folder (door.ogg sits at the story root; media/door.ogg in the story's media/ folder)"
    },
    // ---- HUD actions ----
    hud_action: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "id, Label, action_knot \u2014 or \u2014 id, Label, -> knot" },
      status: "implemented",
      since: "2.0",
      doc: "Declare a persistent HUD button (declared once; effect persists in HUD state). Third part: a sandboxed action knot (logic + ~ hud_route()), or `-> knot` to route the story there directly with no action knot"
    },
    _hud_actions: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "compound", pattern: "id, Label, knot_name" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # hud_action: tags in one beat"
    },
    hud_disable: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Disable HUD actions by id \u2014 one id, or several as a comma list (`fire, scan`; several tags in one beat also add up)"
    },
    hud_enable: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Re-enable HUD actions by id \u2014 one id, or several as a comma list (`fire, scan`; several tags in one beat also add up)"
    },
    _hud_disables: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # hud_disable: tags in one beat"
    },
    _hud_enables: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # hud_enable: tags in one beat"
    },
    _hud_cooldowns: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      internal: true,
      array: true,
      value: { kind: "compound", pattern: "id, seconds, message" },
      status: "implemented",
      since: "2.0",
      doc: "parseTags accumulator for multiple # hud_cooldown: tags in one beat"
    },
    hud_cooldown: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "id, seconds  \u2014 or \u2014  id, seconds, message" },
      status: "implemented",
      since: "2.0",
      doc: "Lock a HUD button for N seconds after each successful press, so a chance action can't be spammed. The button sweeps back to full as it recharges; a press while it is locked does nothing and shows `available in X.X seconds` \u2014 or your message, where `[time]` is the seconds left (`Reactor cooling \u2014 [time]s`). The message is the last field and may contain commas. Runs on its own clock: not reset by knot changes, frozen while the game is paused, kept in saves"
    },
    hud_clear: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Remove all HUD actions"
    },
    hud_uses: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "id, count" },
      status: "implemented",
      since: "2.0",
      doc: "Set a per-scene use limit for a HUD action"
    },
    hud_output: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "enum", values: ["toast", "inline"] },
      status: "implemented",
      since: "2.0",
      doc: "Where HUD action result text appears"
    },
    // ---- Outfits (per-beat directives; the choice itself lives in VARs) ----
    outfit: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Semantic outfit search for the speaking character. A character starts UN-WORN (bare character-root media scope) until this fires \u2014 outfits are opt-in, not auto-applied. Two reserved values: `default` re-selects the character's declared default outfit; `none` un-wears back to the character-root scope"
    },
    outfit_for: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Character slot the outfit tags apply to. Target resolution: outfit_for \u2192 current speaker \u2192 the sole slot of a single-character story; unresolvable = Transparency warning, tag ignored"
    },
    outfit_not: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "comma-list" },
      status: "implemented",
      since: "2.0",
      doc: "Exclusion terms for the outfit search"
    },
    outfit_request: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Resolve a free-text request that the story has already classified as belonging to this capability domain against the target character's outfits. Verdict written to <slot>_request_outcome (exact|substitute|unresolved) / <slot>_request_outfit (stable id) / <slot>_request_label (short human-facing outfit label, falling back to a humanized id) / <slot>_request_reason. exact/substitute AUTO-APPLY the winner and fall through; unresolved applies nothing and takes # on_unresolved: so the story can ask for clarification. Target resolution mirrors # outfit: (outfit_request_for \u2192 speaker \u2192 sole slot)"
    },
    outfit_request_for: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Character slot # outfit_request: applies to (mirrors # outfit_for:)"
    },
    on_unresolved: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "divert" },
      status: "implemented",
      since: "2.0",
      doc: "Clarification divert taken when # outfit_request: returns `unresolved` because it cannot responsibly identify an exact or substitute option. exact/substitute ignore it and fall through"
    },
    outfit_menu: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Open a modal selection list of the target character's outfits \u2014 one row per outfit, a series outfit is ONE row (never its stages) \u2014 (label + fits/prompt description + square thumbnail) and wait for the player's pick. Value = overlay title (empty = default). No LLM call and NO auto-apply: the pick is written to <slot>_request_outcome (always `exact`) / <slot>_request_outfit / <slot>_request_label / <slot>_request_reason (empty) / <slot>_request_desc, then the story falls through to the knot's divert \u2014 read the VARs there (never in this knot), confirm with the player, and commit via `# outfit: $<slot>_request_outfit$` (a series starts at stage 1; the story advances stages). The menu is a mandatory pick (no dismiss); author any decline path as a choice on the confirmation knot. Belongs on a contentless logic knot (tags + divert). Target resolution mirrors # outfit: (outfit_menu_for \u2192 speaker \u2192 sole slot)"
    },
    outfit_menu_for: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Character slot # outfit_menu: applies to (mirrors # outfit_for:)"
    },
    outfit_series: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "delta-expr" },
      status: "implemented",
      since: "2.0",
      doc: "Step (+N/-N) or set (absolute N) the outfit-series index \u2014 plain forms only, no dice/ran. Stages are the character's data (count and looks differ per character): advance relatively as the story moves on and branch on <slot>_outfit_index / _outfit_count / _outfit_at_end"
    },
    outfit_transition: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Knot-level: entering the knot auto-advances the target slot's series (+1, clamped) and plays it as a transition \u2014 one random image from the transition folder (<base>/t<N>) when it has images, else the whole knot is SKIPPED straight to its final divert (nothing inside runs). Value = target slot; bare form resolves speaker \u2192 sole slot. Never combine with # outfit_series"
    },
    _transition_exit: {
      lifecycle: "sticky",
      clearedBy: "knot",
      internal: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Preprocessor-injected skip target for a # outfit_transition knot (the knot's final unconditional divert). Never authored directly"
    },
    // ---- Themes (Agentic Ink 1.1) ----
    theme: {
      // Per-beat CLEARING, sticky-global EFFECT (the # hud_action pattern): the
      // tag is consumed once where it appears; the applied theme lives in
      // StoryPlayer state (mirrored to the injected _agentic_theme VAR for
      // save/restore) and survives knot changes until the next # theme: tag.
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Apply a named theme declared in the /* THEMES: */ header block. Sticky GLOBAL: stays active across knot changes until the next # theme: tag (never auto-cleared). Unknown names warn and play (current theme keeps). User settings override theme values (user > theme > app default)"
    },
    // ---- Dialogue wheel (Agentic Ink 1.2) ----
    wheel: {
      // Per-beat CLEARING, sticky-global EFFECT (the # theme: pattern): consumed
      // once where it appears; the applied preset lives in StoryPlayer state
      // (mirrored to the injected _agentic_wheel VAR for save/restore) and
      // survives knot changes until the next # wheel: tag.
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Apply a named wheel preset declared in the /* WHEELS: */ header block. Sticky GLOBAL: stays active until the next # wheel: tag. EMPTY value resets to the zero-effort auto default. Unknown names warn and play (current preset keeps)"
    },
    wheel_slot: {
      // Choice-line tag: read RAW from StoryChoice.tags (never flows through
      // parseTags/clearing — choice tags are surfaced verbatim by the engine).
      // Registry entry exists for lint + reference; lifecycle is nominal.
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: {
        kind: "enum",
        values: ["up", "up_right", "right", "down_right", "down", "down_left", "left", "up_left"]
      },
      status: "implemented",
      since: "2.0",
      doc: "Pin an Ink choice to a wheel position. Put it INSIDE the bracket (`* [Get in # wheel_slot: right]`) or on bare choice text \u2014 a tag AFTER `]` silently fails to attach (linted). Untagged choices are LLM-placed"
    },
    wheel_x: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "NegPole, PosPole" },
      status: "implemented",
      since: "2.0",
      doc: "X-axis pole labels as a comma pair: left pole, right pole (e.g. `Back off, Press`)"
    },
    wheel_y: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "compound", pattern: "NegPole, PosPole" },
      status: "implemented",
      since: "2.0",
      doc: "Y-axis pole labels as a comma pair: bottom pole, top pole (e.g. `Hostile, Sympathetic`)"
    },
    wheel_up: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content: quoted = said verbatim, unquoted = LLM hint written in the player's voice"
    },
    wheel_up_right: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_right: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_down_right: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_down: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_down_left: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_left: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_up_left: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Wheel position content (see # wheel_up:)"
    },
    wheel_mood: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Emotional register hint for the LLM fill (e.g. tense, playful)"
    },
    wheel_mode: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Free-form question-type hint for the LLM fill (e.g. interrogation, smalltalk, locations)"
    },
    wheel_options: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "number", integer: true, min: 2, max: 8 },
      status: "implemented",
      since: "2.0",
      doc: "Segment cap for this wheel (2-8); segments widen proportionally"
    },
    wheel_static: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "No LLM fill: only concrete segments render (quoted positions, pinned choices, HUD actions). Hint positions cannot be realized (linted)"
    },
    wheel_show_axes: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Show faint axis pole labels at the cardinal points"
    },
    wheel_color_code: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Sentiment tint on SAY segments (agree/disagree/neutral). Kind-based coloring of choice/HUD segments is always on and not affected"
    },
    wheel_enabled: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "implemented",
      since: "2.0",
      doc: "Scene-scoped wheel off-switch (false = text input only for this knot)"
    },
    wheel_topics: {
      // Reserved early (name + comma-list grammar), implemented in the 2.0 beta.
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "comma-list" },
      status: "implemented",
      since: "2.0",
      doc: "Topic hints for the LLM fill (things already revealed in the story, never spoilers)"
    },
    // ---- Reserved tags (name + grammar frozen; engine warns, does nothing) ----
    // For reserved tags, `lifecycle` records the FROZEN future intent while
    // `clearedBy` records today's reality: no clearing mechanism consumes them
    // (media_* prefixed ones excepted), so they sit in currentTags until the
    // knot changes. Wiring them into a clearing set when implemented is additive.
    scene: {
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: scene metadata (today an inert organizational label)"
    },
    screen_effect: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: future screen effects (never bare # effect: \u2014 too close to # media_effect:)"
    },
    music: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: background music (not implemented yet)"
    },
    media_count: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      mediaOption: "count",
      value: { kind: "number", integer: true, min: 1 },
      status: "implemented",
      since: "2.0",
      doc: "Keep the top N hits of a # media: description search as the playlist instead of the default 7 (media_next / media_prev / media_random cycle them; # media_per_line: picks among them). Setting it switches the search to pool mode: the hits stay in CLIP score order and no ranker LLM call is made \u2014 # media_not: still runs its exclusion pass. The image shown is the top hit. Ignored by a named file"
    },
    media_zone: {
      lifecycle: "per-beat",
      clearedBy: "mediaHandler",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: named video segment from a .zones.yaml sidecar"
    },
    voice: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: TTS voice selection (TTS default off)"
    },
    ambient: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: ambient sound bed"
    },
    audio_effect: {
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: audio bus effect preset"
    },
    haptic: {
      lifecycle: "per-beat",
      clearedBy: "knot",
      value: { kind: "enum", values: ["light", "medium", "heavy"] },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: vibration feedback"
    },
    checkpoint_protected: {
      lifecycle: "per-beat",
      clearedBy: "knot",
      value: { kind: "boolean" },
      status: "reserved",
      since: "2.0",
      doc: "Reserved: protected checkpoint"
    },
    // ---- Checkpoints & death (1.7) ----
    checkpoint: {
      // Reserved early (name + prose grammar), implemented in the 2.0 beta.
      // Deliberately
      // NOT expandable: the label's slug IS the checkpoint slot's identity
      // (checkpoint_<slug>), and $var$ expansion would fork one authored
      // checkpoint into per-cast slots, breaking the overwrite-on-reach
      // contract (any run reaching a checkpoint overwrites it).
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Silently write/overwrite this story's checkpoint save slot at the first settle at/after this segment. Value = the checkpoint's label (chapter name), shown in the Continue dialog (chapter select), the Save/Load dialog, and the death screen. The label slugs to the slot name, so the same label always overwrites the same slot; keep labels unique per story. NOT $var$-expanded. The snapshot records the cast that reached it."
    },
    death: {
      // Reserved early (name + prose grammar), implemented in the 2.0 beta.
      // Ships as a
      // TAG, not the design-era GAME.death() external (no game.js engine;
      // kwargs are impossible in Ink externals).
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: `Game over: the knot's prose plays first, then the death screen shows at the END settle (the death knot must end with -> END). Value = the death message (empty = "You died."). Increments the permanent times_died STORY_STAT (story-wide + per-character run) immediately. The screen offers Continue-from-last-checkpoint (when one exists), Restart, and Quit; no completion is credited.`
    },
    death_hint: {
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: 'Optional retry hint shown under the # death: message on the death screen (e.g. "Try dodging left"). Same segment as # death:; ignored without it.'
    }
  };
  var TAG_FAMILIES = [
    {
      prefix: "beat_",
      lifecycle: "per-beat",
      clearedBy: "beatSet",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Per-slot turn-to direction (per-beat like # beat:; cleared by the beat_ prefix loop)"
    },
    {
      prefix: "direction_",
      lifecycle: "sticky",
      clearedBy: "knot",
      expandable: true,
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Per-slot sticky standing direction (a scene override of the story-scoped _direction_<slot> VAR)"
    },
    {
      prefix: "interjection_topics_",
      lifecycle: "sticky",
      clearedBy: "knot",
      value: { kind: "prose" },
      status: "implemented",
      since: "2.0",
      doc: "Per-slot scene override of the character's interjection topics"
    }
  ];
  function isKnownTag(key) {
    if (Object.prototype.hasOwnProperty.call(TAG_REGISTRY, key)) return true;
    return TAG_FAMILIES.some(
      (f2) => key.startsWith(f2.prefix) && key.length > f2.prefix.length
    );
  }
  function getTagEntry(key) {
    if (Object.prototype.hasOwnProperty.call(TAG_REGISTRY, key)) {
      return TAG_REGISTRY[key];
    }
    return TAG_FAMILIES.find(
      (f2) => key.startsWith(f2.prefix) && key.length > f2.prefix.length
    );
  }
  var RESERVED_FUTURE_EXTERNALS = [
    // Audio (planned surface, positional-args form).
    // Fade/crossfade durations are SECONDS, like every Ink time value over a
    // second.
    { name: "audio_music", signature: "audio_music(file, fade_in, loop)" },
    { name: "audio_sfx", signature: "audio_sfx(file)" },
    { name: "audio_fade_out", signature: "audio_fade_out(bus, duration)" },
    { name: "audio_stop", signature: "audio_stop(bus)" },
    { name: "audio_crossfade", signature: "audio_crossfade(file, duration)" },
    { name: "audio_effect", signature: "audio_effect(bus, preset)" },
    { name: "audio_clear_effect", signature: "audio_clear_effect(bus)" },
    // Input system (planned surface). `buttons` is ONE
    // comma-list string ("" = any button) — externals are never variadic.
    { name: "wait_for_input", signature: "wait_for_input(buttons)" },
    { name: "haptic", signature: "haptic(intensity)" },
    { name: "region", signature: "region(name)" },
    // Reserved 2026-10-11 (pre-2.0 namespace pass). region_pos positions a
    // region() on screen (coordinate space defined when built; name + arity
    // frozen). input_speech is the authored dictation prompt — today dictation
    // is a user-level input method with no Ink surface.
    { name: "region_pos", signature: "region_pos(name, x, y, w, h)" },
    { name: "input_speech", signature: "input_speech(prompt)" },
    // Media generation (the tag is the only writer door; no kwargs function form)
    { name: "media_generate", signature: "media_generate(prompt)" },
    { name: "media_generate_cancel", signature: "media_generate_cancel()" },
    // Screen effects deferred from the 1.1 batch (persistent fade state
    // interacts with saves). screen_shake and
    // screen_flash themselves shipped in 1.1 (FRAMEWORK_EXTERNALS).
    { name: "screen_fade", signature: "screen_fade(color, duration)" },
    { name: "screen_fade_in", signature: "screen_fade_in(duration)" },
    // Dialogue wheel (1.2): the wheel auto-appears at input time — no external
    // call is needed. Name frozen zero-arg in case a blocking form is ever
    // wanted; the doc-era kwargs form was impossible in Ink (positional-only).
    { name: "dialogue_wheel", signature: "dialogue_wheel()" }
  ];
  var RESERVED_EXTERNAL_PREFIXES = ["game_"];
  var RESERVED_EXTERNAL_FAMILY_PREFIXES = [
    "media_",
    "timer_",
    "metronome_",
    "pacing_",
    "qte_",
    "screen_",
    "audio_",
    "hud_",
    "dialogue_",
    "input_"
  ];
  var AUTHOR_TAG_PREFIX = "x_";
  var RESERVED_TAG_PREFIXES = [
    "wheel_",
    "theme_",
    "audio_",
    "game_",
    // 2026-12-31 (before the public 2.0): media generation and its companions.
    "media_",
    "video_",
    "generate_"
  ];
  var RESERVED_TAG_NAMES = [
    "generate",
    "video",
    "animate",
    "audio",
    "game",
    "module",
    "activity"
  ];
  var BLOCK_NAMES = ["CHARACTERS", "STYLES", "THEMES", "WHEELS"];
  var AUTHOR_BLOCK_NAMES = ["TODO", "FIXME", "NOTE", "NOTES"];
  var RESERVED_VAR_PREFIXES = [
    "last_",
    "wheel_",
    "qte_",
    "media_playlist_",
    "_story_stat_",
    "_agentic_",
    "_player_",
    "_"
  ];
  var STORY_METADATA_VARS = [
    { name: "_title", kind: "string", doc: "Story title (launcher)" },
    { name: "_description", kind: "string", doc: "One-paragraph description (launcher)" },
    { name: "_author", kind: "string", doc: "Author credit" },
    { name: "_version", kind: "string", doc: "The story's own release number" },
    { name: "_agentic_ink_schema", kind: "string", doc: "Agentic Ink schema the story targets (the one hard compatibility gate)" },
    { name: "_tags", kind: "list", doc: "Launcher tags" },
    { name: "_estimated_minutes", kind: "number", doc: "Estimated play time in minutes" },
    { name: "_compatible_characters", kind: "list", doc: "Suggested character ids" },
    { name: "_content_warnings", kind: "list", doc: "Content warnings shown before play" },
    { name: "_direction", kind: "string", doc: "Story-wide standing direction for every character" },
    { name: "_secret_cast", kind: "bool", doc: "Hide the whole cast behind the launcher spoiler gate" },
    { name: "_llm_url", kind: "string", doc: "Recommended chat-model download (bare host/path; https:// is re-attached)" },
    { name: "_llm_sha256", kind: "string", doc: "SHA-256 of the recommended model file" },
    { name: "_memory_scope", kind: "string", doc: "Story-wide recall scope (open, horizon, story, story_open, none); # memory_scope: overrides per scene" },
    { name: "_memory_outcome", kind: "string", doc: "Where session outcomes are recorded (both, story_only, character_only, off)" },
    { name: "_game_engine", kind: "string", doc: "Reserved: required game.js engine (game.js is not built; parsed by the launcher only)" }
  ];
  var PLAYER_IDENTITY_VARS = [
    "_player_name",
    "_player_pronouns",
    "_player_persona",
    "_player_known",
    "_player_unknown"
  ];
  var RESERVED_PREFIX_EXEMPT_VARS = [
    ...STORY_METADATA_VARS.map((v2) => v2.name),
    ...PLAYER_IDENTITY_VARS
  ];
  var DIRECTION_VAR_PREFIX = "_direction_";
  var UNDERSCORE_VAR_FAMILIES = [DIRECTION_VAR_PREFIX];
  function reservedVarPrefixFor(name, extraExempt = /* @__PURE__ */ new Set()) {
    if (extraExempt.has(name) || RESERVED_PREFIX_EXEMPT_VARS.includes(name)) return void 0;
    if (UNDERSCORE_VAR_FAMILIES.some((p2) => name.startsWith(p2) && name.length > p2.length)) {
      return void 0;
    }
    return RESERVED_VAR_PREFIXES.find((p2) => name.startsWith(p2));
  }
  var SLOT_VARS = [
    { suffix: "", kind: "injected", default: "slot-name" },
    { suffix: "_name", kind: "injected", default: '""' },
    { suffix: "_outfit", kind: "injected", default: '""' },
    { suffix: "_outfit_label", kind: "injected", default: '""' },
    { suffix: "_outfit_folder", kind: "injected", default: '""' },
    { suffix: "_outfit_index", kind: "injected", default: "1" },
    { suffix: "_outfit_count", kind: "injected", default: "1" },
    { suffix: "_outfit_at_start", kind: "injected", default: "true" },
    { suffix: "_outfit_at_end", kind: "injected", default: "true" },
    { suffix: "_outfit_has_transition", kind: "injected", default: "false" },
    { suffix: "_request_outcome", kind: "injected", default: '""' },
    { suffix: "_request_outfit", kind: "injected", default: '""' },
    { suffix: "_request_label", kind: "injected", default: '""' },
    { suffix: "_request_reason", kind: "injected", default: '""' },
    { suffix: "_request_desc", kind: "injected", default: '""' },
    { suffix: "_standing", kind: "opt-in", default: "0" },
    { suffix: "_willing", kind: "opt-in", default: "0" },
    { suffix: "_familiar", kind: "opt-in", default: "0" },
    { suffix: "_memory_count", kind: "opt-in", default: "0" }
  ];
  var RESERVED_IDENTIFIERS = [
    "DICE",
    "DECK",
    "CARD",
    "BOARD",
    "GAME",
    "DISPLAY",
    // 2026-12-31, before the public 2.0: game modules.
    "TURN",
    "MODULE",
    "ACTIVITY"
  ];
  var TIMER_DURATION_PRESETS = [
    "very_short",
    "short",
    "medium",
    "long",
    "very_long",
    "marathon"
  ];
  var registryEntries = Object.entries(TAG_REGISTRY);
  var PER_BEAT_TAGS = new Set(
    registryEntries.filter(([, e2]) => e2.clearedBy === "beatSet").map(([k2]) => k2)
  );
  var EXPANDABLE_TAG_KEYS = new Set(
    registryEntries.filter(([, e2]) => e2.expandable).map(([k2]) => k2)
  );
  var MEDIA_OPTION_TAGS = new Set(
    registryEntries.filter(([, e2]) => e2.mediaOption !== void 0).map(([k2]) => k2)
  );

  // src/lib/inkPreprocessor.ts
  var SLOT_REQUIREMENT_LEVELS = ["outfit", "staged_outfit", "transitions"];
  var CHARACTER_SLOT_KEYS = [
    "description",
    "default",
    "name",
    "tags",
    "personality",
    "temperature",
    "pronouns",
    "first_name",
    "last_name",
    "cast",
    "secret",
    "requires",
    "min_stages"
  ];
  function mapCompiledLineToAuthor(compiledLine, regions) {
    let offset = 0;
    let continuedFrom = null;
    for (const r2 of regions) {
      const firstLine = r2.start + 1;
      const lastLine = r2.start + r2.count;
      if (compiledLine > lastLine) {
        offset += r2.count;
      } else if (compiledLine >= firstLine) {
        if (!r2.continuesAuthorLine) return null;
        continuedFrom = r2.start;
      }
    }
    return (continuedFrom ?? compiledLine) - offset;
  }
  var CHARACTER_PROPERTIES = [
    // Relationship axes (Know / Feel / Do)
    "standing",
    // how they FEEL about you (-100..100)
    "willing",
    // how much they'll DO for you (-100..100)
    // Meta
    "familiar"
    // interaction count (KNOW)
  ];
  var SLOT_EXTERNALS = [
    { name: "standing", signature: "standing(character)" },
    { name: "willing", signature: "willing(character)" },
    { name: "familiar", signature: "familiar(character)" },
    { name: "stat", signature: "stat(character, stat_name)" }
  ];
  var SLOT_EXTERNAL_DECLARATIONS = "\n// === Character slot external functions (auto-injected) ===\n" + SLOT_EXTERNALS.map((e2) => `EXTERNAL ${e2.signature}`).join("\n") + "\n// === End character slot externals ===\n";
  var STORY_STAT_EXTERNALS = [
    { name: "story_stat_set", signature: "story_stat_set(name, value)" },
    { name: "story_stat_increment", signature: "story_stat_increment(name, by)" },
    { name: "story_stat_unlock", signature: "story_stat_unlock(name)" },
    { name: "story_stat_has", signature: "story_stat_has(name)" }
  ];
  var STORY_STAT_EXTERNAL_DECLARATIONS = "\n// === Story stat external functions (auto-injected) ===\n" + STORY_STAT_EXTERNALS.map((e2) => `EXTERNAL ${e2.signature}`).join("\n") + "\n// === End story stat externals ===\n";
  var FRAMEWORK_EXTERNALS = [
    { name: "media", signature: "media(source)" },
    // Agentic Ink 1.10: media() restricted to videos (= # media_type: video).
    { name: "media_video", signature: "media_video(source)" },
    { name: "clear_media", signature: "clear_media()" },
    { name: "hud_route", signature: "hud_route(target)" },
    { name: "timer_cancel", signature: "timer_cancel()" },
    { name: "timer_pause", signature: "timer_pause()" },
    { name: "timer_resume", signature: "timer_resume()" },
    { name: "timer_stop", signature: "timer_stop()" },
    { name: "metronome_set_bpm", signature: "metronome_set_bpm(bpm)" },
    { name: "metronome_stop", signature: "metronome_stop()" },
    { name: "pacing_pause", signature: "pacing_pause(seconds)" },
    { name: "pacing_speed", signature: "pacing_speed(speed)" },
    { name: "qte_prompt", signature: "qte_prompt(action, duration, fail)" },
    { name: "qte_sequence", signature: "qte_sequence(buttons, duration, fail)" },
    { name: "qte_mash", signature: "qte_mash(button, target, duration, fail)" },
    { name: "qte_choice", signature: "qte_choice(options, duration, fail)" },
    { name: "dialogue_text", signature: "dialogue_text(prompt)" },
    { name: "media_next", signature: "media_next()" },
    { name: "media_prev", signature: "media_prev()" },
    { name: "media_random", signature: "media_random()" },
    // Screen effects (Agentic Ink 1.1). One-shot, fire-and-forget: they resolve
    // immediately, they do not hold the story for the effect's duration.
    // Durations are MILLISECONDS (function-arg grammar rule).
    { name: "screen_shake", signature: "screen_shake(intensity, duration_ms)" },
    { name: "screen_flash", signature: "screen_flash(color, duration_ms)" }
  ];
  var FRAMEWORK_RESULT_VARS = [
    // Media resolution results (set by resolveAndApplyMedia)
    { name: "last_media_path", default: '""' },
    { name: "last_media_filename", default: '""' },
    { name: "last_media_description", default: '""' },
    { name: "last_media_confidence", default: "0" },
    { name: "last_media_was_generated", default: "false" },
    { name: "last_media_candidates", default: '""' },
    { name: "last_media_reasoning", default: '""' },
    { name: "last_media_source", default: '"none"' },
    { name: "last_media_score_source", default: '"none"' },
    // Media playlist cursor (set by media_next/media_prev and each search)
    { name: "media_playlist_index", default: "0" },
    { name: "media_playlist_count", default: "0" },
    // QTE outcomes
    { name: "qte_success", default: "false" },
    { name: "qte_result", default: '""' },
    { name: "qte_attempts_used", default: "0" },
    { name: "qte_presses", default: "0" },
    // Scoring
    { name: "last_score_change", default: "0" },
    { name: "total_score", default: "0" }
  ];
  function extractStoryStatDeclarations(source, warnings) {
    const declRe = /^[ \t]*STORY_STAT[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=[ \t]*(.+?)[ \t]*$/gm;
    const declarations = [];
    let match;
    while ((match = declRe.exec(source)) !== null) {
      const def = match[2];
      const kind = def.startsWith('"') ? "text" : "number";
      if (kind === "text" && !/^"([^"]*)"[ \t]*(\/\/.*)?$/.test(def)) {
        warnings.push(
          `STORY_STAT ${match[1]} has a malformed string default (${def}). Use one complete quoted string, e.g. STORY_STAT ${match[1]} = ""`
        );
      }
      declarations.push({ name: match[1], default: def, kind });
    }
    const cleaned = source.replace(declRe, "");
    return { declarations, source: cleaned };
  }
  function generateStoryStatMirrorVars(decls) {
    if (decls.length === 0) return "";
    const lines = decls.map((d2) => `VAR _story_stat_${d2.name} = ${d2.default}`).join("\n");
    return `
// === Story stat mirror variables (auto-injected) ===
${lines}
// === End story stat mirror variables ===
`;
  }
  function rewriteStoryStatCalls(source, declaredKinds, warnings, addedLines) {
    const maskedComments = [];
    let out = source.split("\n").map((line) => {
      const idx = line.indexOf("//");
      if (idx === -1) return line;
      const slot = maskedComments.push(line.slice(idx)) - 1;
      return `${line.slice(0, idx)}\0C${slot}\0`;
    }).join("\n");
    const restoreComments = (text) => text.replace(/\u0000C(\d+)\u0000/g, (_m, i2) => maskedComments[Number(i2)]);
    out = out.replace(
      /STORY_STAT\.unlock\(\s*("([^"]+)")\s*\)/g,
      (_m, quoted) => `story_stat_unlock(${quoted})`
    );
    out = out.replace(
      /STORY_STAT\.has\(\s*("([^"]+)")\s*\)/g,
      (_m, quoted) => `story_stat_has(${quoted})`
    );
    const validateName = (kind, name) => {
      if (!declaredKinds.has(name)) {
        warnings.push(
          `STORY_STAT.${kind}("${name}") references undeclared stat. Add 'STORY_STAT ${name} = 0' (or appropriate default) at the top of the file.`
        );
      }
    };
    const tildeLineRe = /^([ \t]*)~([ \t]*)STORY_STAT\.(set|increment|add)\(\s*"([^"]+)"\s*(?:,\s*(.+?)\s*)?\)\s*(\u0000C\d+\u0000)?\s*$/gm;
    out = out.replace(tildeLineRe, (_m, indent, gap, method, name, expr, maskedTrail, offset, whole) => {
      validateName(method, name);
      if (addedLines) {
        let originalLine = 0;
        for (let i2 = 0; i2 < offset; i2++) if (whole.charCodeAt(i2) === 10) originalLine++;
        addedLines.push(originalLine + 1 + addedLines.length);
      }
      const mirror = `_story_stat_${name}`;
      const trail = maskedTrail ? ` ${maskedTrail}` : "";
      if (method === "set") {
        const value2 = expr ?? "0";
        return `${indent}~${gap}${mirror} = ${value2}
${indent}~${gap}story_stat_set("${name}", ${mirror})${trail}`;
      }
      if ((method === "increment" || method === "add") && declaredKinds.get(name) === "text") {
        warnings.push(
          `STORY_STAT.${method}("${name}") \u2014 this stat was declared with a string default and cannot be incremented. Use ~ STORY_STAT.set("${name}", ...).`
        );
        return `${indent}~${gap}${mirror} = ${mirror}
${indent}~${gap}story_stat_increment("${name}", 1)${trail}`;
      }
      if (method === "increment") {
        return `${indent}~${gap}${mirror} = ${mirror} + 1
${indent}~${gap}story_stat_increment("${name}", 1)${trail}`;
      }
      const value = expr ?? "1";
      const operand = /^[A-Za-z_][\w.]*$/.test(value) ? value : `(${value})`;
      return `${indent}~${gap}${mirror} = ${mirror} + ${operand}
${indent}~${gap}story_stat_increment("${name}", ${value})${trail}`;
    });
    const stragglerRe = /STORY_STAT\.(set|increment|add)\(/g;
    let stragglerMatch;
    while ((stragglerMatch = stragglerRe.exec(out)) !== null) {
      warnings.push(
        `STORY_STAT.${stragglerMatch[1]}(...) must appear on its own '~' line. It has side effects and cannot be used inside an expression.`
      );
    }
    out = out.replace(/STORY_STAT\.get\(\s*"([^"]+)"\s*\)/g, (_m, name) => {
      validateName("get", name);
      return `_story_stat_${name}`;
    });
    const reservedMethods = /* @__PURE__ */ new Set(["set", "increment", "add", "unlock", "has", "get"]);
    out = out.replace(/STORY_STAT\.([a-zA-Z_][a-zA-Z0-9_]*)/g, (full, name) => {
      if (reservedMethods.has(name)) return full;
      validateName("<access>", name);
      return `_story_stat_${name}`;
    });
    return restoreComments(out);
  }
  function blankLines(match) {
    return match.replace(/[^\n]+/g, "");
  }
  function extractCharactersBlock(source) {
    const blockRegex = /\/\*\s*\nCHARACTERS:\s*\n([\s\S]*?)\*\//;
    const match = source.match(blockRegex);
    if (!match) {
      return { slots: [], issues: [], source, found: false };
    }
    const yamlContent = match[1];
    const slots = [];
    const issues = [];
    const bodyStartLine = source.slice(0, (match.index ?? 0) + match[0].indexOf(yamlContent)).split("\n").length;
    const lines = yamlContent.split("\n");
    let currentSlot = null;
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      const lineNo = bodyStartLine + index;
      const slotMatch = line.match(/^  (\w+):\s*$/);
      if (slotMatch) {
        if (currentSlot) {
          slots.push(currentSlot);
        }
        currentSlot = { name: slotMatch[1] };
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+)$/);
      if (propMatch && currentSlot) {
        const [, key, value] = propMatch;
        if (key === "description") {
          currentSlot.description = value.trim();
        } else if (key === "default") {
          currentSlot.default = value.trim();
        } else if (key === "name") {
          currentSlot.displayName = value.trim();
        } else if (key === "tags") {
          currentSlot.tags = value.split(",").map((t5) => t5.trim());
        } else if (key === "personality") {
          currentSlot.personality = value.trim();
        } else if (key === "temperature") {
          const temp = parseFloat(value.trim());
          if (!isNaN(temp)) {
            currentSlot.temperature = temp;
          }
        } else if (key === "pronouns") {
          currentSlot.pronouns = value.trim();
        } else if (key === "first_name") {
          currentSlot.firstName = value.trim();
        } else if (key === "last_name") {
          currentSlot.lastName = value.trim();
        } else {
          const problem2 = applySlotCastingKey(currentSlot, key, value.trim());
          if (problem2) {
            issues.push({ line: lineNo, slot: currentSlot.name, key, ...problem2 });
          }
        }
      }
    }
    if (currentSlot) {
      slots.push(currentSlot);
    }
    const cleanedSource = source.replace(blockRegex, blankLines);
    return { slots, issues, source: cleanedSource, found: true };
  }
  function applySlotCastingKey(slot, key, value) {
    switch (key) {
      case "cast": {
        const intent = value.toLowerCase();
        if (intent !== "story" && intent !== "player") {
          return { kind: "bad-value", message: `cast: expects story or player, got "${value}"` };
        }
        slot.cast = intent;
        return null;
      }
      case "secret": {
        const flag = value.toLowerCase();
        if (flag !== "true" && flag !== "false") {
          return { kind: "bad-value", message: `secret: expects true or false, got "${value}"` };
        }
        slot.secret = flag === "true";
        return null;
      }
      case "requires": {
        const wanted = value.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
        const unknown = wanted.filter(
          (part) => !SLOT_REQUIREMENT_LEVELS.includes(part)
        );
        const highest = Math.max(
          -1,
          ...wanted.map((part) => SLOT_REQUIREMENT_LEVELS.indexOf(part))
        );
        raiseSlotRequirement(slot, highest);
        return unknown.length > 0 ? {
          kind: "bad-value",
          message: `requires: unknown requirement ${unknown.map((u2) => `"${u2}"`).join(", ")} (expected ${SLOT_REQUIREMENT_LEVELS.join(", ")})`
        } : null;
      }
      case "min_stages": {
        const stages = Number(value);
        if (!Number.isInteger(stages) || stages < 1) {
          return { kind: "bad-value", message: `min_stages: expects a whole number \u2265 1, got "${value}"` };
        }
        slot.minStages = stages;
        raiseSlotRequirement(slot, stages >= 2 ? 1 : 0);
        return null;
      }
      default:
        return { kind: "unknown-key", message: `unknown CHARACTERS key "${key}" on slot "${slot.name}"` };
    }
  }
  function raiseSlotRequirement(slot, level) {
    const current = slot.requires ? slot.requires.length - 1 : -1;
    const top = Math.max(current, level);
    if (top >= 0) slot.requires = SLOT_REQUIREMENT_LEVELS.slice(0, top + 1);
  }
  function parseCharacterSlots(source) {
    return extractCharactersBlock(source).slots;
  }
  function characterSlotIssues(source) {
    return extractCharactersBlock(source).issues;
  }
  function extractStylesBlock(source) {
    const blockRegex = /\/\*\s*\nSTYLES:\s*\n([\s\S]*?)\*\//;
    const match = source.match(blockRegex);
    if (!match) {
      return { styles: {}, source, found: false };
    }
    const styles = {};
    const lines = match[1].split("\n");
    let currentName = null;
    for (const raw of lines) {
      const line = raw.replace(/#.*$/, "");
      if (!line.trim()) continue;
      const nameMatch = line.match(/^  (\w+):\s*$/);
      if (nameMatch) {
        currentName = nameMatch[1];
        styles[currentName] = {};
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+)$/);
      if (propMatch && currentName) {
        const [, key, valueRaw] = propMatch;
        const value = valueRaw.trim();
        const st2 = styles[currentName];
        switch (key) {
          case "color":
            st2.color = value;
            break;
          case "size":
            st2.size = value;
            break;
          case "speed":
            st2.speed = value;
            break;
          case "font":
            st2.font = value;
            break;
          case "bold":
            st2.bold = value === "true";
            break;
          case "italic":
            st2.italic = value === "true";
            break;
          case "strikethrough":
            st2.strikethrough = value === "true";
            break;
          case "float":
            st2.float = value === "true";
            break;
        }
      }
    }
    return { styles, source: source.replace(blockRegex, blankLines), found: true };
  }
  function extractThemesBlock(source) {
    const blockRegex = /\/\*\s*\nTHEMES:\s*\n([\s\S]*?)\*\//;
    const match = source.match(blockRegex);
    if (!match) {
      return { themes: {}, source, found: false };
    }
    const themes = {};
    const lines = match[1].split("\n");
    let currentName = null;
    for (const raw of lines) {
      const line = raw.replace(/#.*$/, "");
      if (!line.trim()) continue;
      const nameMatch = line.match(/^  (\w+):\s*$/);
      if (nameMatch) {
        currentName = nameMatch[1];
        themes[currentName] = {};
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+)$/);
      if (propMatch && currentName) {
        themes[currentName][propMatch[1]] = propMatch[2].trim();
      }
    }
    return { themes, source: source.replace(blockRegex, blankLines), found: true };
  }
  function parseThemes(source) {
    return extractThemesBlock(source).themes;
  }
  function extractWheelsBlock(source) {
    const blockRegex = /\/\*\s*\nWHEELS:\s*\n([\s\S]*?)\*\//;
    const match = source.match(blockRegex);
    if (!match) {
      return { wheels: {}, source, found: false };
    }
    const wheels = {};
    const lines = match[1].split("\n");
    let currentName = null;
    for (const raw of lines) {
      const line = raw.replace(/#.*$/, "");
      if (!line.trim()) continue;
      const nameMatch = line.match(/^  (\w+):\s*$/);
      if (nameMatch) {
        currentName = nameMatch[1];
        wheels[currentName] = {};
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
      if (propMatch && currentName) {
        wheels[currentName][propMatch[1]] = propMatch[2];
      }
    }
    return { wheels, source: source.replace(blockRegex, blankLines), found: true };
  }
  function parseWheels(source) {
    return extractWheelsBlock(source).wheels;
  }
  var THEME_STATE_VAR = "_agentic_theme";
  var WHEEL_STATE_VAR = "_agentic_wheel";
  function generateSlotVariables(slots) {
    if (slots.length === 0) return "";
    const injected = SLOT_VARS.filter((v2) => v2.kind === "injected");
    const declarations = slots.flatMap(
      (slot) => injected.map(
        (v2) => `VAR ${slot.name}${v2.suffix} = ${v2.default === "slot-name" ? `"${slot.name}"` : v2.default}`
      )
    ).join("\n");
    return `
// === Character slot variables (auto-injected) ===
${declarations}
// === End slot variables ===
`;
  }
  function extractCharacters(source) {
    const characters = [];
    const charTagMatch = source.match(/#\s*characters:\s*([^\n]+)/i);
    if (charTagMatch) {
      const charList = charTagMatch[1];
      characters.push(
        ...charList.split(",").map((c2) => c2.trim().toLowerCase()).filter((c2) => c2.length > 0)
      );
    }
    const compatMatch = source.match(
      /VAR\s+_compatible_characters\s*=\s*"([^"]+)"/
    );
    if (compatMatch) {
      const compatList = compatMatch[1];
      for (const char of compatList.split(",").map((c2) => c2.trim().toLowerCase())) {
        if (char && !characters.includes(char)) {
          characters.push(char);
        }
      }
    }
    return characters;
  }
  function preprocessInk(source, explicitCharacters) {
    const warnings = [];
    const errors = [];
    let processed = source;
    const injectedVars = [];
    const injectedRegions = [];
    const externalCheck = checkReservedExternals(processed);
    errors.push(...externalCheck.errors);
    warnings.push(...externalCheck.warnings);
    errors.push(...checkReservedFlowNames(processed));
    errors.push(...checkPersistKeyword(processed));
    errors.push(...checkCharacterKeyword(processed));
    const yielded = yieldedExternalNames(processed);
    for (const [name, { line, kind }] of yielded) {
      warnings.push(
        `line ${line}: your ${kind} "${name}" has the same name as the built-in function ${name}(), which was added in a later version. Your ${kind} is used and the built-in is not available in this story. Rename the ${kind} if you want to call the built-in.`
      );
    }
    const yieldedExternals = [...yielded.keys()];
    processed = injectFrameworkExternals(processed, injectedRegions);
    const { slots, source: sourceWithoutBlock, found: hasCharactersBlock } = extractCharactersBlock(processed);
    if (hasCharactersBlock) {
      processed = sourceWithoutBlock;
      console.log(
        `[inkPreprocessor] Found CHARACTERS block with ${slots.length} slots:`,
        slots.map((s2) => s2.name)
      );
    }
    const slotNames = slots.map((s2) => s2.name);
    if (slotNames.includes(PLAYER_OWNER)) {
      errors.push(
        `CHARACTERS block: a slot can't be named "${PLAYER_OWNER}" \u2014 {${PLAYER_OWNER}.she}-style keys print the player's pronouns. Rename the slot (e.g. "hero").`
      );
    }
    errors.push(...checkSlotWordKeys(source, slotNames));
    const slotWords = rewriteSlotWords(processed, slotNames);
    processed = slotWords.source;
    if (slotWords.count > 0) {
      processed = injectAtTop(processed, SLOT_WORD_EXTERNAL_DECLARATION, injectedRegions);
    }
    const { styles: textStyles, source: sourceWithoutStyles, found: hasStylesBlock } = extractStylesBlock(processed);
    if (hasStylesBlock) {
      processed = sourceWithoutStyles;
      console.log(
        `[inkPreprocessor] Found STYLES block with ${Object.keys(textStyles).length} custom styles:`,
        Object.keys(textStyles)
      );
    }
    const { themes, source: sourceWithoutThemes, found: hasThemesBlock } = extractThemesBlock(processed);
    if (hasThemesBlock) {
      processed = sourceWithoutThemes;
      console.log(
        `[inkPreprocessor] Found THEMES block with ${Object.keys(themes).length} themes:`,
        Object.keys(themes)
      );
    }
    const { wheels, source: sourceWithoutWheels, found: hasWheelsBlock } = extractWheelsBlock(processed);
    if (hasWheelsBlock) {
      processed = sourceWithoutWheels;
      console.log(
        `[inkPreprocessor] Found WHEELS block with ${Object.keys(wheels).length} presets:`,
        Object.keys(wheels)
      );
    }
    const { declarations: storyStatDecls, source: sourceWithoutStoryStats } = extractStoryStatDeclarations(processed, warnings);
    processed = sourceWithoutStoryStats;
    const storyStatNames = storyStatDecls.map((d2) => d2.name);
    const storyStatKinds = {};
    for (const d2 of storyStatDecls) storyStatKinds[d2.name] = d2.kind;
    if (storyStatDecls.length > 0) {
      console.log(
        `[inkPreprocessor] Found ${storyStatDecls.length} STORY_STAT declarations:`,
        storyStatNames
      );
    }
    if (slots.length > 0) {
      processed = injectAtTop(processed, SLOT_EXTERNAL_DECLARATIONS, injectedRegions);
    }
    if (storyStatDecls.length > 0) {
      processed = injectAtTop(processed, STORY_STAT_EXTERNAL_DECLARATIONS, injectedRegions);
    }
    if (slots.length > 0) {
      const slotVars = generateSlotVariables(slots);
      processed = injectAfterExternals(processed, slotVars, injectedRegions);
    }
    if (storyStatDecls.length > 0) {
      processed = injectAfterExternals(
        processed,
        generateStoryStatMirrorVars(storyStatDecls),
        injectedRegions
      );
      const statCallLines = [];
      processed = rewriteStoryStatCalls(
        processed,
        new Map(Object.entries(storyStatKinds)),
        warnings,
        statCallLines
      );
      for (const index of statCallLines) {
        recordInsertion(injectedRegions, index, 1, true);
      }
    }
    if (hasThemesBlock && !declaredVarNames(processed).has(THEME_STATE_VAR)) {
      processed = injectAfterExternals(
        processed,
        `
// === Theme persistence variable (auto-injected) ===
VAR ${THEME_STATE_VAR} = ""
// === End theme persistence variable ===
`,
        injectedRegions
      );
    }
    if (hasWheelsBlock && !declaredVarNames(processed).has(WHEEL_STATE_VAR)) {
      processed = injectAfterExternals(
        processed,
        `
// === Wheel persistence variable (auto-injected) ===
VAR ${WHEEL_STATE_VAR} = ""
// === End wheel persistence variable ===
`,
        injectedRegions
      );
    }
    processed = injectFrameworkResultVars(processed, injectedRegions);
    processed = injectTransitionExits(processed, warnings);
    const detectedChars = extractCharacters(source);
    const characters = explicitCharacters ?? detectedChars;
    for (const slot of slots) {
      if (!characters.includes(slot.name)) {
        characters.push(slot.name);
      }
    }
    if (characters.length === 0 && slots.length === 0) {
      const inferredChars = inferCharactersFromUsage(source);
      if (inferredChars.length > 0) {
        characters.push(...inferredChars);
        warnings.push(
          `Inferred characters from usage: ${inferredChars.join(", ")}. Consider adding '# characters: ${inferredChars.join(", ")}' to your story.`
        );
      }
    }
    for (const char of characters) {
      for (const prop of CHARACTER_PROPERTIES) {
        const dotPattern = new RegExp(`\\b${char}\\.${prop}\\b`, "g");
        const varName = `${char}_${prop}`;
        if (dotPattern.test(processed)) {
          processed = processed.replace(dotPattern, varName);
          if (!injectedVars.includes(varName)) {
            injectedVars.push(varName);
          }
        }
      }
    }
    if (injectedVars.length > 0) {
      processed = injectVariableDeclarations(processed, injectedVars, injectedRegions);
    }
    injectedRegions.sort((a2, b2) => a2.start - b2.start);
    return {
      source: processed,
      injectedVariables: injectedVars,
      characters,
      characterSlots: slots,
      textStyles,
      themes,
      wheels,
      storyStats: storyStatNames,
      storyStatKinds,
      warnings,
      errors,
      injectedRegions,
      yieldedExternals
    };
  }
  function declaredExternalNames(source) {
    const names = /* @__PURE__ */ new Set();
    const re2 = /^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(/gm;
    let match;
    while ((match = re2.exec(source)) !== null) {
      names.add(match[1]);
    }
    return names;
  }
  function signatureArity(argList) {
    const inner = argList.trim();
    if (inner === "") return 0;
    return inner.split(",").length;
  }
  function declaredExternalsWithArity(source) {
    const out = /* @__PURE__ */ new Map();
    const re2 = /^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(([^)]*)\)/gm;
    let match;
    while ((match = re2.exec(source)) !== null) {
      if (!out.has(match[1])) out.set(match[1], signatureArity(match[2]));
    }
    return out;
  }
  function checkReservedExternals(source) {
    const declared = declaredExternalsWithArity(source);
    const errors = [];
    const warnings = [];
    const futureNames = new Set(RESERVED_FUTURE_EXTERNALS.map((e2) => e2.name));
    for (const [name, arity] of declared) {
      const framework = FRAMEWORK_EXTERNALS.find((e2) => e2.name === name);
      if (framework) {
        const expectedArity = signatureArity(
          framework.signature.replace(/^[^(]*\(/, "").replace(/\)\s*$/, "")
        );
        if (arity === expectedArity) {
          warnings.push(
            `"EXTERNAL ${name}(...)" is unnecessary \u2014 ${name} is a built-in Agentic Story function and is provided automatically. The declaration matches the built-in signature, so it is accepted; you can delete the line.`
          );
        } else {
          errors.push(
            `"EXTERNAL ${name}(...)" declares ${arity} argument${arity === 1 ? "" : "s"}, but the built-in Agentic Story function is "${framework.signature}". Remove the declaration (it is provided automatically), or rename your function to something else.`
          );
        }
      } else if (name === SLOT_WORD_EXTERNAL) {
        errors.push(
          `You cannot declare "${name}" as an external function \u2014 it is internal to Agentic Story (it prints {slot.she}-style names and pronouns). Rename your function to something else.`
        );
      } else if (futureNames.has(name)) {
        errors.push(
          `You cannot declare "${name}" as an external function \u2014 the name is reserved for a future version of Agentic Story. Rename your function to something else.`
        );
      } else {
        const prefix = RESERVED_EXTERNAL_PREFIXES.find((p2) => name.startsWith(p2));
        if (prefix) {
          errors.push(
            `You cannot declare "${name}" as an external function \u2014 the "${prefix}*" name prefix is reserved for future Agentic Story features. Rename your function to something else.`
          );
        }
      }
    }
    return { errors, warnings };
  }
  var SLOT_WORD_BRACE_RE = /\{\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\}/g;
  var SLOT_WORD_EXTERNAL_DECLARATION = `
// === Names and pronouns in story text (auto-injected) ===
EXTERNAL ${SLOT_WORD_EXTERNAL}(owner, key)
// === End names and pronouns ===
`;
  var NAMES_AND_PRONOUNS_DOC = "authoring-kit/docs/reference/concepts/names-and-pronouns.md";
  function isSlotWord(owner, key, slotNames) {
    const parsed = parseSlotWordKey(key);
    if (!parsed) return false;
    if (owner === PLAYER_OWNER) return parsed.kind === "pronoun";
    return slotNames.has(owner);
  }
  function checkSlotWordKeys(source, slotNames) {
    const errors = [];
    const slots = new Set(slotNames);
    const lines = commentBlankedLines(source);
    for (let idx = 0; idx < lines.length; idx++) {
      for (const m2 of lines[idx].matchAll(SLOT_WORD_BRACE_RE)) {
        const [form, owner, key] = m2;
        const lineNo = idx + 1;
        const parsed = parseSlotWordKey(key);
        if (owner === PLAYER_OWNER) {
          if (parsed?.kind === "name") {
            errors.push(
              `line ${lineNo}: ${form} \u2014 the player has no ${key}. Print the player's name with {_player_name}; {player.<pronoun>} keys work (${NAMES_AND_PRONOUNS_DOC}).`
            );
          }
          continue;
        }
        if (!slots.has(owner) || parsed) continue;
        if (CHARACTER_PROPERTIES.includes(key)) continue;
        const suggestion = suggestSlotWordKey(key);
        errors.push(
          `line ${lineNo}: ${form} \u2014 "${key}" is not a name or pronoun key.` + (suggestion ? ` Did you mean {${owner}.${suggestion}}?` : "") + ` Keys: first_name, last_name, or any pronoun (she, he, they, her, him, them, his, hers, their, theirs, herself, \u2026), Capitalized at a sentence start. {${owner}} prints the full name. (${NAMES_AND_PRONOUNS_DOC})`
        );
      }
    }
    return errors;
  }
  function rewriteSlotWords(source, slotNames) {
    const slots = new Set(slotNames);
    let count = 0;
    const out = source.split("\n").map((line) => {
      const cut = line.indexOf("//");
      const code = cut === -1 ? line : line.slice(0, cut);
      const rest = cut === -1 ? "" : line.slice(cut);
      const rewritten = code.replace(SLOT_WORD_BRACE_RE, (form, owner, key) => {
        if (!isSlotWord(owner, key, slots)) return form;
        count++;
        return `{${SLOT_WORD_EXTERNAL}("${owner}", "${key}")}`;
      });
      return rewritten + rest;
    });
    return { source: out.join("\n"), count };
  }
  function usesPlayerSlotWords(source) {
    for (const m2 of source.matchAll(SLOT_WORD_BRACE_RE)) {
      if (m2[1] === PLAYER_OWNER && parseSlotWordKey(m2[2])?.kind === "pronoun") return true;
    }
    return false;
  }
  function frameworkFunctionNames() {
    const names = /* @__PURE__ */ new Map();
    for (const e2 of FRAMEWORK_EXTERNALS) {
      if (!e2.since) names.set(e2.name, "builtin");
    }
    for (const e2 of SLOT_EXTERNALS) names.set(e2.name, "builtin");
    for (const e2 of STORY_STAT_EXTERNALS) names.set(e2.name, "builtin");
    for (const e2 of RESERVED_FUTURE_EXTERNALS) names.set(e2.name, "reserved");
    names.set(SLOT_WORD_EXTERNAL, "builtin");
    return names;
  }
  function flowNameOnLine(line) {
    const fn = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
    if (fn) return { name: fn[1], kind: "function" };
    const flow = line.match(/^[ \t]*(={2,})[ \t]*([A-Za-z_]\w*)/) ?? line.match(/^[ \t]*(=)(?!=)[ \t]*([A-Za-z_]\w*)/);
    if (!flow || flow[2] === "function") return null;
    return { name: flow[2], kind: flow[1].length >= 2 ? "knot" : "stitch" };
  }
  function yieldedExternalNames(source, externals = FRAMEWORK_EXTERNALS) {
    const out = /* @__PURE__ */ new Map();
    const added = new Set(externals.filter((e2) => e2.since).map((e2) => e2.name));
    if (added.size === 0) return out;
    const lines = commentBlankedLines(source);
    for (let idx = 0; idx < lines.length; idx++) {
      const flow = flowNameOnLine(lines[idx]);
      if (flow && added.has(flow.name) && !out.has(flow.name)) {
        out.set(flow.name, { line: idx + 1, kind: flow.kind });
      }
    }
    return out;
  }
  function frameworkExternalsToInject(source, externals = FRAMEWORK_EXTERNALS) {
    const declared = declaredExternalNames(source);
    const yielded = yieldedExternalNames(source, externals);
    return externals.filter((e2) => !declared.has(e2.name) && !yielded.has(e2.name));
  }
  function checkReservedFlowNames(source) {
    const errors = [];
    const reserved = frameworkFunctionNames();
    const lines = commentBlankedLines(source);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const lineNo = idx + 1;
      const fn = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
      if (fn) {
        const name2 = fn[1];
        const kind2 = reserved.get(name2);
        if (kind2 === "builtin") {
          errors.push(
            `line ${lineNo}: "function ${name2}" \u2014 ${name2} is a built-in Agentic Story function. Ink treats a function with a built-in's name as a fallback, so the built-in would silently replace yours at runtime. Rename your function.`
          );
        } else if (kind2 === "reserved") {
          errors.push(
            `line ${lineNo}: "function ${name2}" \u2014 ${name2} is reserved for a future version of Agentic Story; once it ships, the built-in would silently replace your function. Rename your function.`
          );
        } else {
          const prefix = RESERVED_EXTERNAL_PREFIXES.find((p2) => name2.startsWith(p2));
          if (prefix) {
            errors.push(
              `line ${lineNo}: "function ${name2}" \u2014 the "${prefix}*" function name prefix is reserved for future Agentic Story features. Rename your function.`
            );
          }
        }
        continue;
      }
      const flow = line.match(/^[ \t]*(={2,})[ \t]*([A-Za-z_]\w*)/) ?? line.match(/^[ \t]*(=)(?!=)[ \t]*([A-Za-z_]\w*)/);
      if (!flow || flow[2] === "function") continue;
      const name = flow[2];
      const kind = reserved.get(name);
      if (!kind) continue;
      const what = flow[1].length >= 2 ? "Knot" : "Stitch";
      errors.push(
        kind === "builtin" ? `line ${lineNo}: ${what} "${name}" has the same name as the built-in Agentic Story function ${name}() \u2014 Ink can't tell them apart, so diverts and calls resolve to the wrong one. Rename the ${what.toLowerCase()}.` : `line ${lineNo}: ${what} "${name}" has the same name as the reserved Agentic Story function ${name}() \u2014 once it ships, this story would stop compiling. Rename the ${what.toLowerCase()}.`
      );
    }
    return errors;
  }
  function checkPersistKeyword(source) {
    const errors = [];
    const re2 = /^[ \t]*PERSIST\b.*$/gm;
    let match;
    while ((match = re2.exec(source)) !== null) {
      errors.push(
        `"${match[0].trim()}" \u2014 PERSIST is not supported. Remove it; for state that must survive sessions, use character stats (custom stats in the character TOML), STORY_STAT (numbers, or quoted text), or a story-owned character.`
      );
    }
    return errors;
  }
  function checkCharacterKeyword(source) {
    const errors = [];
    const re2 = /^[ \t]*CHARACTER[ \t]+(\w+)[ \t]*=.*$/gm;
    let match;
    while ((match = re2.exec(source)) !== null) {
      errors.push(
        `"${match[0].trim()}" \u2014 \`CHARACTER x = "..."\` is not supported and would print as prose at story start. Declare the slot in the /* CHARACTERS: */ block instead:
  /*
  CHARACTERS:
    ${match[1]}:
      description: ...
      default: <character_id>
  */
The block auto-injects VAR ${match[1]} (the display name, rebound to whoever the player casts), so {${match[1]}} in prose follows the swap.`
      );
    }
    return errors;
  }
  function checkStringLiteralComments(source) {
    const errors = [];
    const lines = source.split("\n");
    let inBlock = false;
    for (let idx = 0; idx < lines.length; idx++) {
      const raw = lines[idx];
      let i2 = 0;
      let inString = false;
      let commentedString = false;
      while (i2 < raw.length) {
        if (inBlock) {
          const end = raw.indexOf("*/", i2);
          if (end === -1) {
            i2 = raw.length;
          } else {
            inBlock = false;
            i2 = end + 2;
          }
          continue;
        }
        const ch = raw[i2];
        if (ch === '"') {
          inString = !inString;
          i2++;
          continue;
        }
        if (!inString && ch === "/" && raw[i2 + 1] === "*") {
          inBlock = true;
          i2 += 2;
          continue;
        }
        if (ch === "/" && raw[i2 + 1] === "/") {
          commentedString = inString;
          break;
        }
        i2++;
      }
      if (commentedString) {
        errors.push(describeStringLiteralComment(raw, idx + 1));
      }
    }
    return errors;
  }
  function describeStringLiteralComment(raw, lineNo) {
    const trimmed = raw.trim();
    const metadataVar = trimmed.match(/^VAR[ \t]+(_\w+)[ \t]*=[ \t]*"(.*)$/);
    const head = `line ${lineNo}: "${trimmed}" \u2014 Ink treats "//" as the start of a comment even inside a quoted string, so this line loses its closing quote and the story cannot compile.`;
    if (metadataVar) {
      const [, name, rest] = metadataVar;
      const bare = rest.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/"[^"]*$/, "");
      return `${head}
Remove the scheme (https://) from VAR ${name} \u2014 write the bare host and path:
  VAR ${name} = "${bare}"
The app re-attaches https:// when it resolves the URL.`;
    }
    return `${head}
Remove the "//". If this is a URL, drop the "https://" scheme and write the bare host and path \u2014 the app re-attaches https:// when it resolves it.`;
  }
  function injectFrameworkExternals(source, regions) {
    const missing = frameworkExternalsToInject(source);
    if (missing.length === 0) return source;
    const block = "// === Framework external functions (auto-injected) ===\n" + missing.map((e2) => `EXTERNAL ${e2.signature}`).join("\n") + "\n// === End framework externals ===\n";
    return injectAtTop(source, block, regions);
  }
  function declaredVarNames(source) {
    const names = /* @__PURE__ */ new Set();
    const re2 = /^[ \t]*VAR[ \t]+([A-Za-z_]\w*)[ \t]*=/gm;
    let match;
    while ((match = re2.exec(source)) !== null) {
      names.add(match[1]);
    }
    return names;
  }
  function injectFrameworkResultVars(source, regions) {
    const declared = declaredVarNames(source);
    const missing = FRAMEWORK_RESULT_VARS.filter((v2) => !declared.has(v2.name));
    if (missing.length === 0) return source;
    const block = "// === Framework result variables (auto-injected) ===\n" + missing.map((v2) => `VAR ${v2.name} = ${v2.default}`).join("\n") + "\n// === End framework result variables ===\n";
    return injectAfterExternals(source, block, regions);
  }
  function commentBlankedLines(source) {
    const lines = source.split("\n");
    const out = [];
    let inBlock = false;
    for (const raw of lines) {
      let line = "";
      let i2 = 0;
      while (i2 < raw.length) {
        if (inBlock) {
          const end = raw.indexOf("*/", i2);
          if (end === -1) {
            i2 = raw.length;
          } else {
            inBlock = false;
            i2 = end + 2;
          }
        } else {
          const block = raw.indexOf("/*", i2);
          const lineComment = raw.indexOf("//", i2);
          if (lineComment !== -1 && (block === -1 || lineComment < block)) {
            line += raw.slice(i2, lineComment);
            i2 = raw.length;
          } else if (block !== -1) {
            line += raw.slice(i2, block);
            inBlock = true;
            i2 = block + 2;
          } else {
            line += raw.slice(i2);
            i2 = raw.length;
          }
        }
      }
      out.push(line);
    }
    return out;
  }
  function injectTransitionExits(source, warnings) {
    const raw = source.split("\n");
    const clean = commentBlankedLines(source);
    const knots = [];
    for (let i2 = 0; i2 < clean.length; i2++) {
      const m2 = clean[i2].trim().match(/^===\s*([A-Za-z_]\w*)/);
      if (m2) {
        if (knots.length > 0) knots[knots.length - 1].end = i2;
        knots.push({ name: m2[1], start: i2, end: clean.length });
      }
    }
    const exitRe = /^\s*->\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*$/;
    for (const knot of knots) {
      let tagLine = -1;
      for (let i2 = knot.start; i2 < knot.end; i2++) {
        if (/#\s*outfit_transition\b/.test(clean[i2])) {
          tagLine = i2;
          break;
        }
      }
      if (tagLine === -1) continue;
      if (/#\s*_transition_exit\b/.test(clean[tagLine])) continue;
      let lastLine = -1;
      for (let i2 = knot.end - 1; i2 >= knot.start; i2--) {
        if (clean[i2].trim().length > 0) {
          lastLine = i2;
          break;
        }
      }
      const exitMatch = lastLine >= 0 ? clean[lastLine].match(exitRe) : null;
      const target = exitMatch?.[1];
      if (!target || target === "DONE" || target === "END") {
        warnings.push(
          `Transition knot '${knot.name}' has no unconditional final '-> target' divert \u2014 skip will fail open and play the knot even without transition media. End the knot with a plain '-> knot_name' line.`
        );
        continue;
      }
      const line = raw[tagLine];
      const commentIdxs = [line.indexOf("//"), line.indexOf("/*")].filter((i2) => i2 >= 0);
      const insertAt = commentIdxs.length > 0 ? Math.min(...commentIdxs) : line.length;
      raw[tagLine] = `${line.slice(0, insertAt).trimEnd()} # _transition_exit: ${target}` + (insertAt < line.length ? ` ${line.slice(insertAt)}` : "");
    }
    return raw.join("\n");
  }
  function recordInsertion(regions, start, count, continuesAuthorLine = false) {
    if (count <= 0) return;
    for (const r2 of regions) {
      if (r2.start >= start) r2.start += count;
    }
    regions.push(continuesAuthorLine ? { start, count, continuesAuthorLine } : { start, count });
  }
  function injectAtTop(source, content, regions) {
    if (!content.endsWith("\n")) content += "\n";
    if (regions) recordInsertion(regions, 0, content.split("\n").length - 1);
    return content + source;
  }
  function injectAfterExternals(source, content, regions) {
    const lines = source.split("\n");
    let insertAt = -1;
    for (let i2 = 0; i2 < lines.length; i2++) {
      if (lines[i2].trim().startsWith("EXTERNAL ")) {
        let j2 = i2;
        while (j2 + 1 < lines.length && lines[j2 + 1].trim().startsWith("EXTERNAL ")) {
          j2++;
        }
        insertAt = j2 + 1;
        break;
      }
    }
    if (insertAt >= 0) {
      if (regions) recordInsertion(regions, insertAt, content.split("\n").length);
      lines.splice(insertAt, 0, content);
      return lines.join("\n");
    }
    return injectAtTop(source, content, regions);
  }
  function inferCharactersFromUsage(source) {
    const inferred = /* @__PURE__ */ new Set();
    for (const prop of CHARACTER_PROPERTIES) {
      const pattern = new RegExp(`\\b(\\w+)\\.${prop}\\b`, "g");
      let match;
      while ((match = pattern.exec(source)) !== null) {
        const potentialChar = match[1].toLowerCase();
        if (![
          "this",
          "self",
          "story",
          "game",
          "player",
          "dice",
          "deck",
          "card",
          "board",
          "display"
        ].includes(potentialChar)) {
          inferred.add(potentialChar);
        }
      }
    }
    return Array.from(inferred);
  }
  function injectVariableDeclarations(source, variables, regions) {
    if (variables.length === 0) return source;
    const declarations = variables.map((v2) => `VAR ${v2} = 0`).join("\n");
    const header = `
// === Auto-generated character state variables ===
// Declared automatically because the story uses them
${declarations}
// === End auto-generated ===
`;
    const lines = source.split("\n");
    let lastVarLine = -1;
    let firstKnotLine = -1;
    for (let i2 = 0; i2 < lines.length; i2++) {
      const trimmed = lines[i2].trim();
      if (trimmed.startsWith("VAR ") || trimmed.startsWith("CONST ")) {
        lastVarLine = i2;
      }
      if (trimmed.startsWith("===") && firstKnotLine === -1) {
        firstKnotLine = i2;
      }
    }
    let insertAt;
    if (lastVarLine >= 0) {
      insertAt = lastVarLine + 1;
    } else if (firstKnotLine >= 0) {
      insertAt = firstKnotLine;
    } else {
      insertAt = 0;
    }
    if (regions) recordInsertion(regions, insertAt, header.split("\n").length);
    lines.splice(insertAt, 0, header);
    return lines.join("\n");
  }
  function usesExtensions(source) {
    if (/\/\*\s*\nCHARACTERS:/.test(source)) {
      return true;
    }
    if (/\/\*\s*\nSTYLES:/.test(source)) {
      return true;
    }
    if (/\/\*\s*\nTHEMES:/.test(source)) {
      return true;
    }
    if (/\/\*\s*\nWHEELS:/.test(source)) {
      return true;
    }
    if (/\bSTORY_STAT\b/.test(source)) {
      return true;
    }
    if (/^[ \t]*PERSIST\b/m.test(source)) {
      return true;
    }
    if (/^[ \t]*=/m.test(source) && checkReservedFlowNames(source).length > 0) {
      return true;
    }
    for (const prop of CHARACTER_PROPERTIES) {
      if (new RegExp(`\\b\\w+\\.${prop}\\b`).test(source)) {
        return true;
      }
    }
    if (/dialogue_text\s*\(/.test(source)) {
      return true;
    }
    if (usesPlayerSlotWords(source)) {
      return true;
    }
    if (/\bstanding\s*\(/.test(source)) {
      return true;
    }
    if (/\bwilling\s*\(/.test(source)) {
      return true;
    }
    if (/\bfamiliar\s*\(/.test(source)) {
      return true;
    }
    if (/\bstat\s*\(/.test(source)) {
      return true;
    }
    for (const { name } of FRAMEWORK_EXTERNALS) {
      if (new RegExp(`\\b${name}\\s*\\(`).test(source)) {
        return true;
      }
    }
    if (/#\s*media(_\w+)?\b/.test(source)) {
      return true;
    }
    if (/#\s*llm_scoring\b/i.test(source)) {
      return true;
    }
    return false;
  }

  // src/lib/inkInclude.ts
  var INCLUDE_LIMITS = {
    /** INCLUDE lines per story. */
    maxFiles: 100,
    /** Bytes per included file (1 MiB). */
    maxFileBytes: 1024 * 1024,
    /** Bytes for the main file plus every included file (4 MiB). */
    maxTotalBytes: 4 * 1024 * 1024,
    /** Folder levels below the story folder. */
    maxFolders: 4,
    /** Characters in one INCLUDE path. */
    maxPathLength: 200
  };
  var RULE_FOR_CODE = {
    "include-empty": "include-path",
    "include-quoted": "include-path",
    "include-backslash": "include-path",
    "include-network": "include-path",
    "include-absolute": "include-path",
    "include-drive": "include-path",
    "include-slashes": "include-path",
    "include-parent": "include-path",
    "include-dot": "include-path",
    "include-hidden": "include-path",
    "include-chars": "include-path",
    "include-not-ink": "include-path",
    "include-reserved-name": "include-path",
    "include-too-deep": "include-path",
    "include-entry-name": "include-path",
    "include-position": "include-placement",
    "include-nested": "include-placement",
    "include-duplicate": "include-placement",
    "include-case-clash": "include-placement",
    "include-missing": "include-not-found",
    "include-case": "include-not-found",
    "include-not-file": "include-not-found",
    "include-not-utf8": "include-not-found",
    "include-unreadable": "include-not-found",
    "include-symlink": "include-outside-story",
    "include-outside": "include-outside-story",
    "include-too-large": "include-limits",
    "include-total-size": "include-limits",
    "include-too-many": "include-limits",
    "include-header-content": "include-file-content",
    "include-block": "include-file-content",
    "include-metadata": "include-file-content",
    "include-open-comment": "include-file-content",
    "include-not-loaded": "include-not-loaded",
    "include-internal": "include-not-loaded",
    "ink-file-not-included": "ink-file-not-included"
  };
  function includeRuleFor(code) {
    return RULE_FOR_CODE[code] ?? "include-not-loaded";
  }
  function problem(code, fields = {}) {
    return {
      code,
      severity: code === "ink-file-not-included" ? "warning" : "error",
      line: fields.line ?? null,
      path: fields.path ?? null,
      file: fields.file ?? null,
      detail: fields.detail ?? null,
      other_line: fields.other_line ?? null
    };
  }
  function stripInkComments(text) {
    let out = "";
    let i2 = 0;
    const n2 = text.length;
    while (i2 < n2) {
      const c2 = text[i2];
      if (c2 === "/" && text[i2 + 1] === "/") {
        while (i2 < n2 && text[i2] !== "\n" && text[i2] !== "\r") i2++;
        continue;
      }
      if (c2 === "/" && text[i2 + 1] === "*") {
        const end = text.indexOf("*/", i2 + 2);
        const body = end === -1 ? text.slice(i2 + 2) : text.slice(i2 + 2, end);
        for (const ch of body) if (ch === "\n") out += "\n";
        if (end === -1) return { text: out, openBlock: true };
        i2 = end + 2;
        continue;
      }
      out += c2;
      i2++;
    }
    return { text: out, openBlock: false };
  }
  function normalizeInkText(text) {
    const noBom = text.charCodeAt(0) === 65279 ? text.slice(1) : text;
    return noBom.replace(/\r\n?/g, "\n");
  }
  var INCLUDE_LINE = /^[ \t]*INCLUDE(.*)$/;
  var KNOT_HEADER = /^[ \t]*={2,}/;
  function scanFile(normalized) {
    const stripped = stripInkComments(normalized);
    const lines = stripped.text.split("\n");
    const firstKnot = lines.findIndex((l2) => KNOT_HEADER.test(l2));
    const candidates = [];
    lines.forEach((line, i2) => {
      const m2 = INCLUDE_LINE.exec(line);
      if (m2) {
        candidates.push({
          line: i2 + 1,
          rest: m2[1],
          aboveFirstKnot: firstKnot === -1 || i2 < firstKnot
        });
      }
    });
    return { lines, firstKnot, openBlock: stripped.openBlock, candidates };
  }
  function candidatePath(rest) {
    if (rest === "" || !/^[ \t]/.test(rest)) return null;
    const path = rest.replace(/^[ \t]+|[ \t]+$/g, "");
    return path === "" ? null : path;
  }
  var WINDOWS_DEVICE_NAMES = /* @__PURE__ */ new Set([
    "con",
    "prn",
    "aux",
    "nul",
    "com1",
    "com2",
    "com3",
    "com4",
    "com5",
    "com6",
    "com7",
    "com8",
    "com9",
    "lpt1",
    "lpt2",
    "lpt3",
    "lpt4",
    "lpt5",
    "lpt6",
    "lpt7",
    "lpt8",
    "lpt9"
  ]);
  function checkIncludePath(path, entryNames = []) {
    const fail = (code, detail = null) => ({ code, detail });
    if (path.startsWith('"') || path.startsWith("'")) return fail("include-quoted");
    if (path.startsWith("\\\\")) return fail("include-network");
    if (path.includes("\\")) return fail("include-backslash");
    if (path.startsWith("//")) return fail("include-network");
    if (path.startsWith("/") || path.startsWith("~")) return fail("include-absolute");
    if (path.includes(":")) return fail("include-drive");
    const segments = path.split("/");
    if (segments.some((s2) => s2 === "")) return fail("include-slashes");
    if (segments.some((s2) => s2 === "..")) return fail("include-parent");
    if (segments.some((s2) => s2 === ".")) return fail("include-dot");
    if (segments.some((s2) => s2.startsWith("."))) return fail("include-hidden");
    if (segments.some((s2) => !/^[A-Za-z0-9_.-]+$/.test(s2) || s2.endsWith("."))) {
      return fail("include-chars");
    }
    const last = segments[segments.length - 1];
    if (!last.endsWith(".ink") || last.length <= ".ink".length) return fail("include-not-ink");
    for (const segment of segments) {
      const stem = segment.split(".")[0].toLowerCase();
      if (WINDOWS_DEVICE_NAMES.has(stem)) return fail("include-reserved-name", segment);
    }
    if (segments.length - 1 > INCLUDE_LIMITS.maxFolders || path.length > INCLUDE_LIMITS.maxPathLength) {
      return fail("include-too-deep");
    }
    if (segments.length === 1 && entryNames.includes(last.toLowerCase())) {
      return fail("include-entry-name", last);
    }
    return null;
  }
  function hasIncludeLine(source) {
    if (!/^[ \t]*INCLUDE/m.test(source)) return false;
    return scanFile(normalizeInkText(source)).candidates.length > 0;
  }
  var HEADER_DECLARATION = /^[ \t]*(VAR|CONST|LIST|EXTERNAL|STORY_STAT)\b/;
  var FRAMEWORK_BLOCK = /\/\*[ \t]*\n[ \t]*(CHARACTERS|STYLES|THEMES|WHEELS):/g;
  var VAR_DECLARATION = /^[ \t]*VAR[ \t]+([A-Za-z_]\w*)/;
  var METADATA_VAR_NAMES = new Set(STORY_METADATA_VARS.map((v2) => v2.name));
  function checkIncludedFileContent(path, normalized, scanned) {
    const problems = [];
    if (scanned.openBlock) problems.push(problem("include-open-comment", { file: path }));
    for (const candidate of scanned.candidates) {
      problems.push(problem("include-nested", { file: path, line: candidate.line }));
    }
    const headerEnd = scanned.firstKnot === -1 ? scanned.lines.length : scanned.firstKnot;
    for (let i2 = 0; i2 < headerEnd; i2++) {
      const line = scanned.lines[i2];
      if (line.trim() === "" || HEADER_DECLARATION.test(line) || INCLUDE_LINE.test(line)) continue;
      problems.push(problem("include-header-content", { file: path, line: i2 + 1 }));
      break;
    }
    FRAMEWORK_BLOCK.lastIndex = 0;
    let block;
    while ((block = FRAMEWORK_BLOCK.exec(normalized)) !== null) {
      const line = normalized.slice(0, block.index).split("\n").length;
      problems.push(problem("include-block", { file: path, line, detail: block[1] }));
    }
    scanned.lines.forEach((line, i2) => {
      const m2 = VAR_DECLARATION.exec(line);
      if (m2 && METADATA_VAR_NAMES.has(m2[1])) {
        problems.push(problem("include-metadata", { file: path, line: i2 + 1, detail: m2[1] }));
      }
    });
    return problems;
  }
  function mergeIncludes(mainSource, includes) {
    const hostFiles = includes?.files ?? [];
    const hostProblems = includes?.problems ?? [];
    if (hostFiles.length === 0 && hostProblems.length === 0 && !hasIncludeLine(mainSource)) {
      return { source: mainSource, segments: null, problems: [] };
    }
    const main = normalizeInkText(mainSource);
    const scannedMain = scanFile(main);
    const problems = [...hostProblems];
    const fileByLine = /* @__PURE__ */ new Map();
    for (const file of hostFiles) {
      const candidate = scannedMain.candidates.find((c2) => c2.line === file.line);
      const agrees = candidate !== void 0 && candidate.aboveFirstKnot && candidatePath(candidate.rest) === file.path && checkIncludePath(file.path) === null && !fileByLine.has(file.line) && ![...fileByLine.values()].some((f2) => f2.path.toLowerCase() === file.path.toLowerCase());
      if (!agrees) {
        problems.push(problem("include-internal", { line: file.line, path: file.path }));
        continue;
      }
      fileByLine.set(file.line, file);
    }
    for (const candidate of scannedMain.candidates) {
      if (fileByLine.has(candidate.line)) continue;
      const reported = hostProblems.some((p2) => p2.file === null && p2.line === candidate.line);
      if (reported) continue;
      const path = candidatePath(candidate.rest);
      problems.push(
        problem(includes ? "include-internal" : "include-not-loaded", { line: candidate.line, path })
      );
    }
    if (scannedMain.openBlock && fileByLine.size > 0) {
      problems.push(problem("include-open-comment"));
    }
    const prepared = [...fileByLine.values()].sort((a2, b2) => a2.line - b2.line).map((file) => {
      const normalized = normalizeInkText(file.content);
      const scanned = scanFile(normalized);
      problems.push(...checkIncludedFileContent(file.path, normalized, scanned));
      const lines = normalized.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const headerEnd = scanned.firstKnot === -1 ? lines.length : Math.min(scanned.firstKnot, lines.length);
      return { file, lines, headerEnd };
    });
    if (problems.some((p2) => p2.severity === "error") || prepared.length === 0) {
      return { source: mainSource, segments: null, problems };
    }
    const out = [];
    const segments = [];
    const emit = (file, fileLine, text) => {
      out.push(text);
      const last = segments[segments.length - 1];
      if (last && last.file === file && last.fileStart + last.count === fileLine) {
        last.count++;
      } else {
        segments.push({ mergedStart: out.length, count: 1, file, fileStart: fileLine });
      }
    };
    const mainLines = main.split("\n");
    if (mainLines[mainLines.length - 1] === "") mainLines.pop();
    const preparedByLine = new Map(prepared.map((p2) => [p2.file.line, p2]));
    mainLines.forEach((text, i2) => {
      const included = preparedByLine.get(i2 + 1);
      if (!included) {
        emit(null, i2 + 1, text);
        return;
      }
      if (included.headerEnd === 0) {
        emit(null, i2 + 1, "");
        return;
      }
      for (let j2 = 0; j2 < included.headerEnd; j2++) emit(included.file.path, j2 + 1, included.lines[j2]);
    });
    for (const included of prepared) {
      for (let j2 = included.headerEnd; j2 < included.lines.length; j2++) {
        emit(included.file.path, j2 + 1, included.lines[j2]);
      }
    }
    return { source: out.join("\n") + "\n", segments, problems };
  }
  function locateMergedLine(segments, mergedLine) {
    if (segments === null) return { file: null, line: mergedLine };
    for (const s2 of segments) {
      if (mergedLine >= s2.mergedStart && mergedLine < s2.mergedStart + s2.count) {
        return { file: s2.file, line: s2.fileStart + (mergedLine - s2.mergedStart) };
      }
    }
    const last = segments[segments.length - 1];
    return last ? { file: last.file, line: last.fileStart + last.count - 1 } : { file: null, line: mergedLine };
  }
  function relocateMessageLines(message, segments) {
    if (segments === null) return message;
    return message.replace(/\bline (\d+)\b(?! \(in framework-injected)/g, (_whole, num) => {
      const where = locateMergedLine(segments, parseInt(num, 10));
      return where.file === null ? `line ${where.line}` : `'${where.file}' line ${where.line}`;
    });
  }
  function describeIncludeProblem(p2) {
    const P2 = p2.path ?? "";
    switch (p2.code) {
      case "include-empty":
        return "INCLUDE needs a space and a file name, for example: INCLUDE chapters/one.ink";
      case "include-quoted":
        return `INCLUDE ${P2}: write the path without quotes.`;
      case "include-backslash":
        return `INCLUDE ${P2}: use forward slashes (/). Backslashes don't work on every OS.`;
      case "include-network":
        return `INCLUDE ${P2}: network paths aren't allowed.`;
      case "include-absolute":
        return `INCLUDE ${P2}: the path must be relative to the story folder. Absolute paths aren't allowed.`;
      case "include-drive":
        return `INCLUDE ${P2}: drive letters and ":" aren't allowed.`;
      case "include-slashes":
        return `INCLUDE ${P2}: remove the doubled or trailing "/".`;
      case "include-parent":
        return `INCLUDE ${P2}: ".." isn't allowed. An included file must be inside this story's folder.`;
      case "include-dot":
        return `INCLUDE ${P2}: write the path without "./".`;
      case "include-hidden":
        return `INCLUDE ${P2}: files and folders that start with "." can't be included.`;
      case "include-chars":
        return `INCLUDE ${P2}: file names may use letters, digits, "_", "-" and "." only, and can't end with ".".`;
      case "include-not-ink":
        return `INCLUDE ${P2}: only .ink files can be included (lowercase ".ink").`;
      case "include-reserved-name":
        return `INCLUDE ${P2}: "${p2.detail ?? ""}" is a reserved file name on Windows.`;
      case "include-too-deep":
        return `INCLUDE ${P2}: at most ${INCLUDE_LIMITS.maxFolders} folder levels and ${INCLUDE_LIMITS.maxPathLength} characters.`;
      case "include-entry-name":
        return `INCLUDE ${P2}: "${p2.detail ?? P2}" is a main-file name. Rename the included file.`;
      case "include-position":
        return "INCLUDE must be at the top of the main file, above the first knot. If this line is story text, don't start it with the word INCLUDE.";
      case "include-nested":
        return "INCLUDE is only allowed in the story's main file. Move this line there. If it is story text, don't start it with the word INCLUDE.";
      case "include-duplicate":
        return `INCLUDE ${P2}: already included on line ${p2.other_line ?? "?"}.`;
      case "include-case-clash":
        return `INCLUDE ${P2}: differs from "${p2.detail ?? ""}" (line ${p2.other_line ?? "?"}) only by upper/lower case. That breaks on macOS and Windows.`;
      case "include-missing":
        return `INCLUDE ${P2}: no such file in the story folder.`;
      case "include-case":
        return `INCLUDE ${P2}: the file on disk is named "${p2.detail ?? ""}". Names must match exactly, including upper/lower case.`;
      case "include-symlink":
        return `INCLUDE ${P2}: is a symbolic link, or is reached through one. Copy the file into the story folder.`;
      case "include-not-file":
        return `INCLUDE ${P2}: isn't a regular file.`;
      case "include-outside":
        return `INCLUDE ${P2}: resolves outside the story folder. Not loaded.`;
      case "include-not-utf8":
        return `INCLUDE ${P2}: isn't UTF-8 text.`;
      case "include-unreadable":
        return `INCLUDE ${P2}: couldn't be read${p2.detail ? ` (${p2.detail})` : ""}.`;
      case "include-too-large":
        return `INCLUDE ${P2}: is larger than 1 MB.`;
      case "include-total-size":
        return "The story's .ink files total more than 4 MB.";
      case "include-too-many":
        return `More than ${INCLUDE_LIMITS.maxFiles} INCLUDE lines.`;
      case "include-header-content":
        return "Above its first knot, an included file can only have VAR, CONST, LIST, EXTERNAL and STORY_STAT lines. Move this line into a knot.";
      case "include-block":
        return `The ${p2.detail ?? "CHARACTERS"} block belongs in the main file.`;
      case "include-metadata":
        return `VAR ${p2.detail ?? ""} belongs in the main file. The launcher reads it there.`;
      case "include-open-comment":
        return "The file ends inside a /* comment. Close it with */.";
      case "include-not-loaded":
        return P2 ? `INCLUDE ${P2}: the included file wasn't given to the compiler. Check the story from its main file in its folder.` : "INCLUDE: the included file wasn't given to the compiler. Check the story from its main file in its folder.";
      case "include-internal":
        return `INCLUDE ${P2}: the loader and the compiler disagree about this story's files (internal error). Not loaded.`;
      case "ink-file-not-included":
        return `${p2.file ?? P2} is in the story folder but no INCLUDE names it. Its knots aren't part of the story.`;
    }
  }
  function formatIncludeProblem(p2) {
    const level = p2.severity === "warning" ? "WARNING" : "ERROR";
    const file = p2.code === "ink-file-not-included" ? null : p2.file;
    const where = file !== null ? p2.line !== null ? `'${file}' line ${p2.line}: ` : `'${file}': ` : p2.line !== null ? `line ${p2.line}: ` : "";
    return `${level}: ${where}${describeIncludeProblem(p2)}`;
  }

  // src/lib/mediaFormats.ts
  var IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"];
  var VIDEO_EXTENSIONS = ["mp4", "webm", "mov"];
  var UNSUPPORTED_MEDIA_EXTENSIONS = [
    "tif",
    "tiff",
    "heic",
    "heif",
    "jxl",
    "svg",
    "mkv",
    "avi",
    "m4v",
    "wmv"
  ];
  var UNSUPPORTED_RE = new RegExp(`\\.(${UNSUPPORTED_MEDIA_EXTENSIONS.join("|")})$`, "i");
  function unsupportedMediaExtension(source) {
    const m2 = UNSUPPORTED_RE.exec(source.trim());
    return m2 ? m2[1].toLowerCase() : null;
  }

  // src/lib/mediaEffects.ts
  var MEDIA_EFFECT_PRESETS = {
    sepia: "sepia(0.8)",
    blur: "blur(3px)",
    grayscale: "grayscale(1)",
    brightness: "brightness(1.3)",
    contrast: "contrast(1.5)",
    invert: "invert(1)",
    saturate: "saturate(2)"
  };
  var MEDIA_EFFECT_NAMES = Object.keys(MEDIA_EFFECT_PRESETS);
  var TOKEN = /^([A-Za-z_-]+)(?:\((.*)\))?$/;
  var STRENGTH = /^(\d+(?:\.\d+)?|\.\d+)(px|%)?$/;
  function tokenize(value) {
    const out = [];
    let depth = 0;
    let cur = "";
    for (const ch of value) {
      if (ch === "(") depth++;
      if (ch === ")") depth = Math.max(0, depth - 1);
      if (depth === 0 && (ch === "," || /\s/.test(ch))) {
        if (cur) out.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  function parseMediaEffects(value) {
    const result = { filter: null, unknown: [], badStrength: [], malformed: [] };
    if (!value) return result;
    const parts = [];
    for (const token of tokenize(value.trim())) {
      const m2 = TOKEN.exec(token);
      if (!m2) {
        result.malformed.push(token);
        continue;
      }
      const name = m2[1].toLowerCase();
      const preset = MEDIA_EFFECT_PRESETS[name];
      if (!preset) {
        result.unknown.push(m2[1]);
        continue;
      }
      if (m2[2] === void 0) {
        parts.push(preset);
        continue;
      }
      const s2 = STRENGTH.exec(m2[2].trim());
      const unitOk = s2 && (name === "blur" ? s2[2] !== "%" : s2[2] !== "px");
      if (!s2 || !unitOk) {
        result.badStrength.push(token);
        continue;
      }
      const unit = s2[2] ?? (name === "blur" ? "px" : "");
      parts.push(`${name}(${s2[1]}${unit})`);
    }
    result.filter = parts.length ? parts.join(" ") : null;
    return result;
  }

  // src/lib/monologueTags.ts
  var MARK_OVERRIDE_KEYS = ["words", "statements", "hold"];
  var TRAILING_BRACKET_RE = /\s*\[([^\[\]]*)\]\s*$/;
  var PAIR_RE = /^\s*([A-Za-z_]+)\s*:\s*(.+?)\s*$/;
  var NUMBER_RE = /^\d+(?:\.\d+)?$/;
  var INT_RE = /^\d+$/;
  var QUOTED_RE = /^["“](.*)["”]$/s;
  function parseMarkTag(raw) {
    let text = raw.trim();
    const result = { text, verbatim: false };
    const bracket = text.match(TRAILING_BRACKET_RE);
    if (bracket) {
      const inner = bracket[1].trim();
      const looksLikeOverride = inner.length > 0 && /^[A-Za-z_]+\s*:/.test(inner) && !/\[/.test(inner);
      if (looksLikeOverride) {
        const overrides = {};
        let error = null;
        for (const piece of inner.split(",")) {
          const pair = piece.match(PAIR_RE);
          if (!pair) {
            error = `"${piece.trim()}" is not key: value`;
            break;
          }
          const key = pair[1].toLowerCase();
          const value = pair[2];
          if (!MARK_OVERRIDE_KEYS.includes(key)) {
            error = `unknown key "${pair[1]}" (allowed: ${MARK_OVERRIDE_KEYS.join(", ")})`;
            break;
          }
          if (key === "hold") {
            if (!NUMBER_RE.test(value)) {
              error = `hold: ${value} \u2014 expected seconds as a plain number`;
              break;
            }
            overrides.hold = parseFloat(value);
          } else {
            if (!INT_RE.test(value) || parseInt(value, 10) < 1) {
              error = `${key}: ${value} \u2014 expected a whole number \u2265 1`;
              break;
            }
            overrides[key] = parseInt(value, 10);
          }
        }
        if (error) {
          result.bracketError = error;
        } else {
          text = text.slice(0, bracket.index).trim();
          Object.assign(result, overrides);
        }
      }
    }
    const quoted = text.match(QUOTED_RE);
    if (quoted) {
      result.verbatim = true;
      text = quoted[1].trim();
    }
    result.text = text;
    return result;
  }
  var GAP_PRESETS = ["very_short", "short", "medium", "long", "very_long", "marathon"];
  function parseGapTag(raw) {
    const m2 = raw.trim().match(/^(\S+)(?:\s+(locked))?$/i);
    if (!m2) return null;
    const locked = Boolean(m2[2]);
    if (/^\d+(?:\.\d+)?$/.test(m2[1])) return { seconds: parseFloat(m2[1]), locked };
    const preset = m2[1].toLowerCase();
    if (!GAP_PRESETS.includes(preset)) return null;
    return { preset, locked };
  }
  function classifyOnInterrupt(raw) {
    const value = raw.trim();
    if (!value) return null;
    if (/^decide$/i.test(value)) return { kind: "decide" };
    const divert = value.match(/^->\s*([A-Za-z_][\w.]*)\s*$/);
    if (divert) return { kind: "divert", knot: divert[1] };
    const quoted = value.match(QUOTED_RE);
    if (quoted) return { kind: "quote", text: quoted[1].trim() };
    return { kind: "direction", text: value };
  }

  // src/lib/textMarkup.ts
  var FONT_STACKS = {
    sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    serif: 'Georgia, "Times New Roman", Times, serif',
    mono: 'ui-monospace, "Courier New", monospace',
    display: '"Trebuchet MS", "Gill Sans", Verdana, sans-serif',
    handwriting: '"Comic Sans MS", "Segoe Print", cursive'
  };
  var VALID_FONTS = new Set(Object.keys(FONT_STACKS));
  function isValidHex(s2) {
    return /^#?[0-9a-fA-F]{3}$/.test(s2) || /^#?[0-9a-fA-F]{6}$/.test(s2);
  }
  function normalizeHex(s2) {
    if (!isValidHex(s2)) return null;
    let h2 = s2.replace(/^#/, "").toLowerCase();
    if (h2.length === 3) h2 = h2.split("").map((c2) => c2 + c2).join("");
    return h2;
  }

  // src/lib/theme.ts
  var SPEAKER_LABEL_STYLES = ["inline", "banner", "floating", "none"];
  var THEME_PROPERTY_KEYS = [
    "text_box_background",
    "text_box_border",
    "text_box_border_width",
    "text_box_opacity",
    "font_family",
    "font_color",
    "speaker_label_style",
    "background_pattern",
    "background_color",
    "background_border",
    "background_border_width",
    "wheel_choice_accent",
    "wheel_hud_accent"
  ];
  var VALID_FONTS2 = new Set(Object.keys(FONT_STACKS));
  var VALID_LABEL_STYLES = new Set(SPEAKER_LABEL_STYLES);
  function isSafeThemeAssetPath(p2) {
    if (!p2) return false;
    if (p2.startsWith("/") || p2.startsWith("\\")) return false;
    if (/^[A-Za-z]:[\\/]/.test(p2)) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(p2)) return false;
    const segments = p2.split(/[\\/]/);
    return segments.every((s2) => s2 !== ".." && s2.length > 0);
  }
  function validateThemeProperty(key, value) {
    switch (key) {
      case "text_box_background":
      case "font_color":
      case "background_color":
      case "wheel_choice_accent":
      case "wheel_hud_accent": {
        const hex = normalizeHex(value);
        if (!hex) {
          return {
            ok: false,
            message: `expected a 3- or 6-digit hex color WITHOUT '#' (e.g. 3c2814) \u2014 '#' starts a comment inside the block`
          };
        }
        return { ok: true, normalized: hex };
      }
      case "text_box_opacity": {
        const n2 = parseFloat(value);
        if (!/^\d*\.?\d+$/.test(value) || isNaN(n2) || n2 < 0 || n2 > 1) {
          return { ok: false, message: "expected a number between 0 and 1" };
        }
        return { ok: true, normalized: n2 };
      }
      case "text_box_border_width":
      case "background_border_width": {
        const n2 = parseFloat(value);
        if (!/^\d+(\.\d+)?$/.test(value) || isNaN(n2) || n2 < 1 || n2 > 200) {
          return {
            ok: false,
            message: "expected a frame thickness in px (plain number, 1\u2013200)"
          };
        }
        return { ok: true, normalized: n2 };
      }
      case "font_family": {
        const v2 = value.toLowerCase();
        if (!VALID_FONTS2.has(v2)) {
          return {
            ok: false,
            message: `not a font keyword. Allowed: ${Object.keys(FONT_STACKS).join(", ")} (web-safe stacks only \u2014 no external fonts)`
          };
        }
        return { ok: true, normalized: v2 };
      }
      case "speaker_label_style": {
        const v2 = value.toLowerCase();
        if (!VALID_LABEL_STYLES.has(v2)) {
          return {
            ok: false,
            message: `not a recognized style. Allowed: ${SPEAKER_LABEL_STYLES.join(", ")}`
          };
        }
        return { ok: true, normalized: v2 };
      }
      case "text_box_border":
      case "background_pattern":
      case "background_border": {
        if (!isSafeThemeAssetPath(value)) {
          return {
            ok: false,
            message: "expected a story-relative image path (no leading /, no .., no drive letters or URLs) \u2014 theme assets load from the story folder only"
          };
        }
        return { ok: true, normalized: value };
      }
      default:
        return {
          ok: false,
          message: `unknown theme property. Allowed: ${THEME_PROPERTY_KEYS.join(", ")}`
        };
    }
  }

  // src/lib/wheel.ts
  var WHEEL_POSITION_KEYS = [
    "up",
    "up_right",
    "right",
    "down_right",
    "down",
    "down_left",
    "left",
    "up_left"
  ];
  var WHEEL_PROPERTY_KEYS = [
    "x",
    "y",
    ...WHEEL_POSITION_KEYS,
    "mood",
    "mode",
    "topics",
    "options",
    "static",
    "show_axes",
    "color_code"
  ];
  var WHEEL_OPTIONS_MIN = 2;
  var WHEEL_OPTIONS_MAX = 8;
  var POSITION_KEY_SET = new Set(WHEEL_POSITION_KEYS);
  function parseWheelPositionValue(value) {
    const trimmed = value.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return { text: trimmed.slice(1, -1), verbatim: true };
    }
    return { text: trimmed, verbatim: false };
  }
  function parseAxisPair(value) {
    const parts = value.split(",").map((p2) => p2.trim());
    if (parts.length !== 2 || parts.some((p2) => p2.length === 0)) return null;
    return [parts[0], parts[1]];
  }
  function validateWheelProperty(key, value) {
    if (key === "x" || key === "y") {
      const axis = parseAxisPair(value);
      if (!axis) {
        return {
          ok: false,
          message: "expected a comma pole pair `NegPole, PosPole` (exactly two comma-separated labels; pole labels cannot contain commas)"
        };
      }
      return { ok: true, normalized: { kind: "axis", axis } };
    }
    if (POSITION_KEY_SET.has(key)) {
      const position = parseWheelPositionValue(value);
      if (!position.text) {
        return {
          ok: false,
          message: "expected content: a quoted line (said verbatim) or an unquoted LLM hint"
        };
      }
      return { ok: true, normalized: { kind: "position", position } };
    }
    switch (key) {
      case "mood":
      case "mode": {
        const text = value.trim();
        if (!text) return { ok: false, message: "expected a non-empty value" };
        return { ok: true, normalized: { kind: "text", text } };
      }
      case "topics": {
        const topics = value.split(",").map((t5) => t5.trim()).filter((t5) => t5.length > 0);
        if (topics.length === 0) {
          return { ok: false, message: "expected a comma list of topic hints" };
        }
        return { ok: true, normalized: { kind: "topics", topics } };
      }
      case "options": {
        const n2 = parseInt(value.trim(), 10);
        if (!/^\d+$/.test(value.trim()) || isNaN(n2) || n2 < WHEEL_OPTIONS_MIN || n2 > WHEEL_OPTIONS_MAX) {
          return {
            ok: false,
            message: `expected an integer ${WHEEL_OPTIONS_MIN}-${WHEEL_OPTIONS_MAX}`
          };
        }
        return { ok: true, normalized: { kind: "number", n: n2 } };
      }
      case "static":
      case "show_axes":
      case "color_code": {
        const v2 = value.trim().toLowerCase();
        if (v2 !== "true" && v2 !== "false") {
          return { ok: false, message: "expected true or false" };
        }
        return { ok: true, normalized: { kind: "boolean", b: v2 === "true" } };
      }
      default:
        return {
          ok: false,
          message: `unknown wheel property. Allowed: ${WHEEL_PROPERTY_KEYS.join(", ")}`
        };
    }
  }

  // src/lib/inkLint.ts
  var DURATION_SUFFIX_RE = /^\d+(?:\.\d+)?\s*(ms|s|m|sec|secs|min|mins)$/i;
  var NUMBER_RE2 = /^-?\d+(?:\.\d+)?$/;
  var DIVERT_RE = /^->\s*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
  var DICE_RAN_DELTA_RE = /(\d+\s*d\s*\d+|\bran\s*\()/i;
  function editDistance2(a2, b2) {
    const dp = Array.from({ length: b2.length + 1 }, (_2, j2) => j2);
    for (let i2 = 1; i2 <= a2.length; i2++) {
      let prev = dp[0];
      dp[0] = i2;
      for (let j2 = 1; j2 <= b2.length; j2++) {
        const cur = dp[j2];
        dp[j2] = Math.min(
          dp[j2] + 1,
          dp[j2 - 1] + 1,
          prev + (a2[i2 - 1] === b2[j2 - 1] ? 0 : 1)
        );
        prev = cur;
      }
    }
    return dp[b2.length];
  }
  function nearestKnownTag(key) {
    let best = null;
    let bestDist = Infinity;
    for (const known of Object.keys(TAG_REGISTRY)) {
      if (TAG_REGISTRY[known].internal) continue;
      const dist = editDistance2(key, known);
      if (dist < bestDist) {
        bestDist = dist;
        best = known;
      }
    }
    return best !== null && bestDist <= Math.max(2, Math.floor(key.length / 3)) ? best : null;
  }
  function stripComments(source) {
    const lines = source.split("\n");
    const out = [];
    let inBlock = false;
    for (const raw of lines) {
      let line = "";
      let i2 = 0;
      while (i2 < raw.length) {
        if (inBlock) {
          const end = raw.indexOf("*/", i2);
          if (end === -1) {
            i2 = raw.length;
          } else {
            inBlock = false;
            i2 = end + 2;
          }
        } else {
          const block = raw.indexOf("/*", i2);
          const lineComment = raw.indexOf("//", i2);
          if (lineComment !== -1 && (block === -1 || lineComment < block)) {
            line += raw.slice(i2, lineComment);
            i2 = raw.length;
          } else if (block !== -1) {
            line += raw.slice(i2, block);
            inBlock = true;
            i2 = block + 2;
          } else {
            line += raw.slice(i2);
            i2 = raw.length;
          }
        }
      }
      out.push(line);
    }
    return out;
  }
  function extractTagSegments(line) {
    const segments = [];
    let current = null;
    for (let i2 = 0; i2 < line.length; i2++) {
      const ch = line[i2];
      if (ch === "\\" && line[i2 + 1] === "#") {
        if (current !== null) current += "#";
        i2++;
        continue;
      }
      if (ch === "#") {
        if (current !== null) segments.push(current);
        current = "";
        continue;
      }
      if (current !== null) current += ch;
    }
    if (current !== null) segments.push(current);
    return segments;
  }
  function hasVarExpansion(value) {
    return /\$[A-Za-z_]\w*\$/.test(value);
  }
  function checkTagValue(key, value, entry, line, findings) {
    const grammar = entry.value;
    if (value === "") return;
    if (hasVarExpansion(value)) return;
    if (key === "media_from" && /^[A-Za-z]:[\\/]/.test(value)) {
      findings.push({
        line,
        severity: "warning",
        rule: "bad-path",
        tag: key,
        message: `# ${key}: ${value} \u2014 drive-letter paths are not supported. Use "story", a story-relative subfolder (leading "/" is story-relative), or a character slot name.`
      });
      return;
    }
    const unsupportedExt = key === "media" ? unsupportedMediaExtension(value) : null;
    if (unsupportedExt) {
      findings.push({
        line,
        severity: "warning",
        rule: "unsupported-media-format",
        tag: key,
        message: `# ${key}: ${value} \u2014 .${unsupportedExt} is not a supported media format (images: ${IMAGE_EXTENSIONS.join(", ")}; video: ${VIDEO_EXTENSIONS.join(", ")}). The player shows a "Can't decode" notice instead of the file.`
      });
      return;
    }
    if (key === "media_effect") {
      const parsed = parseMediaEffects(value);
      const dropped = [...parsed.unknown, ...parsed.badStrength, ...parsed.malformed];
      if (dropped.length) {
        findings.push({
          line,
          severity: "warning",
          rule: "bad-media-effect",
          tag: key,
          message: `# ${key}: ${value} \u2014 ${dropped.map((d2) => `"${d2}"`).join(", ")} ignored. Known effects: ${MEDIA_EFFECT_NAMES.join(", ")}; optional strength in parentheses \u2014 blur(1px), sepia(0.5), contrast(120%).`
        });
      }
      return;
    }
    switch (grammar.kind) {
      case "enum": {
        const v2 = value.toLowerCase();
        if (grammar.reservedValues?.includes(v2)) {
          findings.push({
            line,
            severity: "warning",
            rule: "reserved-enum-value",
            tag: key,
            message: `# ${key}: ${value} \u2014 "${value}" is a reserved value: the name is frozen but the behavior is not built in this version. Allowed today: ${grammar.values.join(", ")}.`
          });
        } else if (!grammar.values.includes(v2)) {
          findings.push({
            line,
            severity: "warning",
            rule: "bad-enum-value",
            tag: key,
            message: `# ${key}: ${value} \u2014 not a recognized value. Allowed: ${grammar.values.join(", ")}.`
          });
        }
        break;
      }
      case "boolean": {
        const v2 = value.toLowerCase();
        if (v2 !== "true" && v2 !== "false") {
          findings.push({
            line,
            severity: "warning",
            rule: "bad-boolean",
            tag: key,
            message: `# ${key}: ${value} \u2014 expected true or false (or the bare tag, which means true).`
          });
        }
        break;
      }
      case "flag": {
        const v2 = value.toLowerCase();
        if (v2 !== "true" && v2 !== "false") {
          findings.push({
            line,
            severity: "warning",
            rule: "bad-boolean",
            tag: key,
            message: `# ${key}: ${value} \u2014 this tag takes no value (bare tag, or true/false).`
          });
        }
        break;
      }
      case "number": {
        if (DURATION_SUFFIX_RE.test(value)) {
          findings.push({
            line,
            severity: "error",
            rule: "duration-suffix",
            tag: key,
            message: `# ${key}: ${value} \u2014 unit suffixes are not allowed; tag values are plain numbers.`
          });
        } else if (!NUMBER_RE2.test(value)) {
          findings.push({
            line,
            severity: "error",
            rule: "bad-number",
            tag: key,
            message: `# ${key}: ${value} \u2014 expected a number.`
          });
        } else {
          const num = parseFloat(value);
          if (grammar.min !== void 0 && num < grammar.min || grammar.max !== void 0 && num > grammar.max) {
            findings.push({
              line,
              severity: "warning",
              rule: "bad-number",
              tag: key,
              message: `# ${key}: ${value} \u2014 out of range (${grammar.min ?? "-\u221E"}\u2013${grammar.max ?? "\u221E"}).`
            });
          }
        }
        break;
      }
      case "seconds": {
        if (DURATION_SUFFIX_RE.test(value)) {
          findings.push({
            line,
            severity: "error",
            rule: "duration-suffix",
            tag: key,
            message: `# ${key}: ${value} \u2014 unit suffixes are not allowed. Tag durations are SECONDS (plain number) or a preset: ${TIMER_DURATION_PRESETS.join(", ")}.`
          });
        } else if (!NUMBER_RE2.test(value) && !TIMER_DURATION_PRESETS.includes(value.toLowerCase())) {
          findings.push({
            line,
            severity: "error",
            rule: "bad-number",
            tag: key,
            message: `# ${key}: ${value} \u2014 expected seconds (plain number) or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`
          });
        }
        break;
      }
      case "divert": {
        if (!DIVERT_RE.test(value)) {
          findings.push({
            line,
            severity: "warning",
            rule: "bad-divert",
            tag: key,
            message: `# ${key}: ${value} \u2014 expected a divert like "-> knot_name".`
          });
        }
        break;
      }
      case "delta-expr": {
        if (DICE_RAN_DELTA_RE.test(value)) {
          findings.push({
            line,
            severity: "warning",
            rule: "delta-expr-reserved",
            tag: key,
            message: `# ${key}: ${value} \u2014 dice (NdM) and ran(a,b) forms are not supported here; use +N, -N, or an absolute index.`
          });
        }
        break;
      }
    }
  }
  function checkOnceOnlyChoiceLoops(lines) {
    const knots = /* @__PURE__ */ new Map();
    let current = null;
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (!trimmed) continue;
      const knotDecl = trimmed.match(/^===\s*([A-Za-z_]\w*)/);
      if (knotDecl) {
        current = { line: idx + 1, starChoices: 0, plusChoices: 0, hasGather: false, targets: /* @__PURE__ */ new Set() };
        knots.set(knotDecl[1], current);
        continue;
      }
      if (!current) continue;
      if (/^\*/.test(trimmed)) current.starChoices++;
      else if (/^\+/.test(trimmed)) current.plusChoices++;
      else if (/^-(?!>)/.test(trimmed)) current.hasGather = true;
      for (const m2 of trimmed.matchAll(/->\s*([A-Za-z_]\w*)/g)) {
        const target = m2[1];
        if (target !== "DONE" && target !== "END") current.targets.add(target);
      }
    }
    const findings = [];
    for (const [name, info] of knots) {
      if (info.starChoices === 0 || info.plusChoices > 0 || info.hasGather) continue;
      const seen = /* @__PURE__ */ new Set();
      const stack = [...info.targets];
      let cyclic = false;
      while (stack.length > 0) {
        const next = stack.pop();
        if (next === name) {
          cyclic = true;
          break;
        }
        if (seen.has(next)) continue;
        seen.add(next);
        const nextInfo = knots.get(next);
        if (nextInfo) stack.push(...nextInfo.targets);
      }
      if (!cyclic) continue;
      findings.push({
        line: info.line,
        severity: "warning",
        rule: "once-only-choice-loop",
        message: `Knot "${name}" can be revisited (it is in a divert cycle) but every choice in it is once-only "*" \u2014 a return visit finds them consumed, runs out of content, and ends the story. Use "+" for choices that should reappear.`
      });
    }
    return findings;
  }
  function checkFlowNameConventions(lines) {
    const findings = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (!trimmed.startsWith("=")) continue;
      const decl = trimmed.match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
      if (!decl) continue;
      const name = decl[2];
      if (!/^[0-9][A-Za-z0-9_]*$/.test(name)) continue;
      const kind = decl[1].length >= 2 ? "Knot" : "Stitch";
      findings.push({
        line: idx + 1,
        severity: "warning",
        rule: "bad-knot-name",
        message: `${kind} name "${name}" starts with a digit. Ink compiles digit-leading names, but the runtime flow-tracker only recognises names beginning with a letter or "_" \u2014 so this scene folds into its parent in the flow log and is invisible to name-based features (e.g. the divert-into-beat append). Rename to start with a letter/underscore (e.g. "s${name}" or "stage_${name}"). A purely-numeric name does not compile at all.`
      });
    }
    return findings;
  }
  function checkTimerSettingsWithoutTimer(lines) {
    const knots = [{ hasTimerTag: false, settingLines: [] }];
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (/^==/.test(trimmed)) {
        knots.push({ hasTimerTag: false, settingLines: [] });
        continue;
      }
      const current = knots[knots.length - 1];
      const tag = trimmed.match(/^#\s*(timer_idle|timer_duration|timer_fail|timer)\s*:/);
      if (!tag) continue;
      if (tag[1] === "timer" || tag[1] === "timer_idle") current.hasTimerTag = true;
      else current.settingLines.push({ line: idx + 1, key: tag[1] });
    }
    const findings = [];
    for (const knot of knots) {
      if (knot.hasTimerTag) continue;
      for (const { line, key } of knot.settingLines) {
        findings.push({
          line,
          severity: "warning",
          rule: "timer-settings-without-timer",
          tag: key,
          message: `# ${key}: configures a timer, but no # timer: tag ever creates one in this knot \u2014 no countdown arms and nothing will fire. Add "# timer: <name>" (or the gate form "# timer: N -> target") to the segment that should start it.`
        });
      }
    }
    return findings;
  }
  function checkConversationPauses(lines) {
    const findings = [];
    const CONVERSATION_KEYS = /* @__PURE__ */ new Set([
      "llm_scoring",
      "goal",
      "goal_choice",
      "after_exchanges",
      "input_var",
      "exchanges_aware",
      "on_reply"
    ]);
    const tagOf = (trimmed) => {
      const m2 = trimmed.match(/^#\s*([A-Za-z_]\w*)\s*(?::\s*(.*))?$/);
      return m2 ? { key: m2[1].toLowerCase(), value: (m2[2] ?? "").trim() } : null;
    };
    const exchangesOf = (value) => {
      if (value.toLowerCase() === "infinite") return -1;
      const n2 = Number.parseInt(value, 10);
      return Number.isFinite(n2) ? n2 : void 0;
    };
    const knotEnd = (from) => {
      for (let j2 = from + 1; j2 < lines.length; j2++) if (/^\s*==/.test(lines[j2])) return j2;
      return lines.length;
    };
    const nextContent = (from) => {
      for (let j2 = from + 1; j2 < lines.length; j2++) {
        const t5 = lines[j2].trim();
        if (!t5 || t5.startsWith("#")) continue;
        if (/^\s*==/.test(lines[j2])) return -1;
        return j2;
      }
      return -1;
    };
    let stickyMax;
    let stickyType;
    let knotStart = 0;
    let beatLine = -1;
    let groupMax;
    let groupType;
    let groupConversation = false;
    const resetGroup = () => {
      beatLine = -1;
      groupMax = void 0;
      groupType = void 0;
      groupConversation = false;
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      if (!trimmed) continue;
      if (/^==/.test(trimmed)) {
        stickyMax = void 0;
        stickyType = void 0;
        knotStart = idx;
        resetGroup();
        continue;
      }
      if (/^=\s*\w/.test(trimmed)) {
        resetGroup();
        continue;
      }
      if (trimmed.startsWith("#")) {
        const tag = tagOf(trimmed);
        if (!tag) continue;
        if (tag.key === "beat") beatLine = idx;
        if (tag.key === "max_exchanges") {
          groupMax = exchangesOf(tag.value);
          stickyMax = groupMax;
        }
        if (tag.key === "type") {
          groupType = tag.value.toLowerCase();
          stickyType = groupType;
        }
        if (CONVERSATION_KEYS.has(tag.key) && !(tag.key === "llm_scoring" && tag.value === "false")) {
          groupConversation = true;
        }
        continue;
      }
      if (beatLine >= 0) {
        const type = groupType ?? stickyType;
        const max = groupMax ?? stickyMax;
        const isConversation = type !== "monologue" && (max === void 0 || max === -1 || max > 0);
        if (isConversation && trimmed === "...") {
          if (max === void 0 && !groupConversation) {
            findings.push({
              line: idx + 1,
              severity: "warning",
              rule: "pause-beat-default-exchanges",
              message: "This beat has no # max_exchanges:, so it is a 3-exchange conversation \u2014 the `...` waits until the player has talked or pressed Continue. For one line and a tap, add `# max_exchanges: 0`; otherwise set the count you mean."
            });
          }
          const after = nextContent(idx);
          if (after >= 0 && /^[*+]/.test(lines[after].trim())) {
            findings.push({
              line: idx + 1,
              severity: "warning",
              rule: "conversation-pause-before-choices",
              message: "A `...` between a conversation beat and its choices hides the buttons until the conversation ends (Ink builds them only past the pause). The buttons are the way forward \u2014 remove the `...`."
            });
          }
        }
        if (type !== "monologue" && max === -1 && trimmed !== "...") {
          const end = knotEnd(idx);
          const knotLines = lines.slice(knotStart, end).map((l2) => l2.trim());
          const hasExit = knotLines.some(
            (l2) => /^[*+]/.test(l2) || /^#\s*(after_exchanges|timer|timer_idle)\s*:/i.test(l2)
          );
          if (!hasExit) {
            findings.push({
              line: beatLine + 1,
              severity: "warning",
              rule: "infinite-conversation-no-exit",
              message: "`# max_exchanges: infinite` with no way out: no `...` after the beat (Continue), no choice in this knot, no # after_exchanges:, no timer. The player can talk forever and never leave \u2014 add one of them."
            });
          }
        }
      }
      resetGroup();
    }
    return findings;
  }
  function checkDecideUsage(lines) {
    const findings = [];
    const knotStarts = [0];
    for (let i2 = 0; i2 < lines.length; i2++) {
      if (/^==/.test(lines[i2].trim())) knotStarts.push(i2);
    }
    knotStarts.push(lines.length);
    for (let k2 = 0; k2 < knotStarts.length - 1; k2++) {
      const start = knotStarts[k2];
      const end = knotStarts[k2 + 1];
      let decideLine = null;
      const optionLines = [];
      let decideVar = null;
      const outfitRequestLines = [];
      const onUnresolvedLines = [];
      let outfitMenuLine = null;
      let interruptDecide = false;
      for (let i2 = start; i2 < end; i2++) {
        const requestMatch = lines[i2].trim().match(/^#\s*(outfit_request|on_unresolved)\s*:\s*(.*)$/);
        if (requestMatch?.[1] === "outfit_request") outfitRequestLines.push(i2);
        else if (requestMatch?.[1] === "on_unresolved") onUnresolvedLines.push(i2);
        if (outfitMenuLine === null && /^#\s*outfit_menu\s*:/.test(lines[i2].trim())) {
          outfitMenuLine = i2;
        }
        if (/^#\s*on_(?:interrupt|reply)\s*:\s*decide\s*$/i.test(lines[i2].trim())) {
          interruptDecide = true;
        }
        const m2 = lines[i2].trim().match(/^#\s*(decide|option|decide_var)\s*:\s*(.*)$/);
        if (!m2) continue;
        if (m2[1] === "decide") decideLine = i2;
        else if (m2[1] === "option") optionLines.push(i2);
        else decideVar = { name: m2[2].trim(), line: i2 };
      }
      if (decideLine !== null && optionLines.length === 0) {
        findings.push({
          line: decideLine + 1,
          severity: "warning",
          rule: "decide-without-options",
          tag: "decide",
          message: "# decide: has no # option: lines in this knot \u2014 the classifier has nothing to pick from and the tag is ignored. Add one # option: label, description [-> knot] per branch."
        });
      }
      if (decideLine === null && optionLines.length > 0 && !interruptDecide) {
        findings.push({
          line: optionLines[0] + 1,
          severity: "warning",
          rule: "decide-without-options",
          tag: "option",
          message: "# option: lines have no # decide: in this knot \u2014 nothing triggers the classification and they are ignored. Add # decide: <input> to the same beat."
        });
      }
      if (outfitRequestLines.length > 0 && onUnresolvedLines.length === 0) {
        findings.push({
          line: outfitRequestLines[0] + 1,
          severity: "warning",
          rule: "outfit-request-without-unresolved",
          tag: "outfit_request",
          message: "# outfit_request: has no # on_unresolved: clarification divert in this knot \u2014 an ambiguous request or selector failure would fall through with empty result VARs. Add # on_unresolved: -> knot and ask the player one focused follow-up there."
        });
      }
      if (outfitRequestLines.length === 0 && onUnresolvedLines.length > 0) {
        findings.push({
          line: onUnresolvedLines[0] + 1,
          severity: "warning",
          rule: "outfit-request-without-unresolved",
          tag: "on_unresolved",
          message: "# on_unresolved: has no # outfit_request: in this knot, so no selector can take this clarification divert."
        });
      }
      if (outfitMenuLine !== null) {
        const requestVarRe = /[{$]\s*\w+_request_(?:outcome|outfit|label|reason|desc)\b/;
        for (let i2 = outfitMenuLine + 1; i2 < end; i2++) {
          if (requestVarRe.test(lines[i2])) {
            findings.push({
              line: i2 + 1,
              severity: "warning",
              rule: "outfit-menu-var-same-knot",
              tag: "outfit_menu",
              message: "This <slot>_request_* read is evaluated BEFORE the # outfit_menu: handler writes the pick (same Continue), so it sees the previous value. Read the request VARs in the knot this one diverts to."
            });
            break;
          }
        }
      }
      if (decideLine !== null && decideVar && /^\w+$/.test(decideVar.name)) {
        const varRe = new RegExp(`\\{\\s*${decideVar.name}\\b`);
        for (let i2 = decideLine + 1; i2 < end; i2++) {
          if (varRe.test(lines[i2])) {
            findings.push({
              line: i2 + 1,
              severity: "warning",
              rule: "decide-var-same-knot",
              tag: "decide_var",
              message: `This {${decideVar.name} \u2026} is evaluated BEFORE the # decide: handler writes ${decideVar.name} (same Continue), so it reads the previous value. Route with per-option "-> knot" diverts instead, or branch on ${decideVar.name} in a knot this one diverts to.`
            });
            break;
          }
        }
      }
    }
    return findings;
  }
  function checkCheckpointDeathUsage(lines) {
    const findings = [];
    const slugLabel = (label) => label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40).replace(/_+$/, "");
    const knotStarts = [0];
    for (let i2 = 0; i2 < lines.length; i2++) {
      if (/^==/.test(lines[i2].trim())) knotStarts.push(i2);
    }
    knotStarts.push(lines.length);
    const seenSlugs = /* @__PURE__ */ new Map();
    for (let k2 = 0; k2 < knotStarts.length - 1; k2++) {
      const start = knotStarts[k2];
      const end = knotStarts[k2 + 1];
      let deathLine = null;
      let hintLine = null;
      const checkpointLines = [];
      for (let i2 = start; i2 < end; i2++) {
        const m2 = lines[i2].trim().match(/^#\s*(checkpoint|death|death_hint)\s*:\s*(.*)$/);
        if (!m2) continue;
        if (m2[1] === "checkpoint") checkpointLines.push({ line: i2, label: m2[2].trim() });
        else if (m2[1] === "death" && deathLine === null) deathLine = i2;
        else if (m2[1] === "death_hint" && hintLine === null) hintLine = i2;
      }
      for (const cp of checkpointLines) {
        if (cp.label === "") {
          findings.push({
            line: cp.line + 1,
            severity: "warning",
            rule: "checkpoint-empty-label",
            tag: "checkpoint",
            message: "# checkpoint: has no label \u2014 the slot falls back to the knot name, and the Continue dialog shows that internal id. Give the checkpoint a player-facing chapter name."
          });
          continue;
        }
        const slug = slugLabel(cp.label);
        if (slug === "") continue;
        const first = seenSlugs.get(slug);
        if (first !== void 0) {
          findings.push({
            line: cp.line + 1,
            severity: "warning",
            rule: "checkpoint-duplicate-label",
            tag: "checkpoint",
            message: `This checkpoint label lands in the same slot as the one on line ${first + 1} (labels are slugged to "checkpoint_${slug}") \u2014 reaching either overwrites the other. Checkpoint labels are per-story chapter identities; make them unique.`
          });
        } else {
          seenSlugs.set(slug, cp.line);
        }
      }
      if (deathLine !== null && checkpointLines.length > 0) {
        findings.push({
          line: checkpointLines[0].line + 1,
          severity: "warning",
          rule: "checkpoint-in-death-knot",
          tag: "checkpoint",
          message: "# checkpoint: in a knot that also has # death: \u2014 the checkpoint would capture the fatal beat, so the runtime skips the write and this tag does nothing. Put the checkpoint in the knot BEFORE the danger."
        });
      }
      if (deathLine !== null) {
        let endsStory = false;
        for (let i2 = deathLine; i2 < end; i2++) {
          if (/->\s*END\b/.test(lines[i2])) {
            endsStory = true;
            break;
          }
        }
        if (!endsStory) {
          findings.push({
            line: deathLine + 1,
            severity: "warning",
            rule: "death-missing-end",
            tag: "death",
            message: "# death: in a knot with no -> END after it \u2014 the death screen shows at the END settle, so the death knot should play its prose and divert to END. (The runtime warns and shows the screen at the next settle anyway.)"
          });
        }
      }
      if (hintLine !== null && deathLine === null) {
        findings.push({
          line: hintLine + 1,
          severity: "warning",
          rule: "death-hint-orphan",
          tag: "death_hint",
          message: "# death_hint: has no # death: in this knot \u2014 the hint only renders on the death screen and is ignored here. Put both tags in the same segment."
        });
      }
    }
    return findings;
  }
  function checkMediaCountUsage(lines) {
    const findings = [];
    const knotStarts = [0];
    for (let i2 = 0; i2 < lines.length; i2++) {
      if (/^==/.test(lines[i2].trim())) knotStarts.push(i2);
    }
    knotStarts.push(lines.length);
    for (let k2 = 0; k2 < knotStarts.length - 1; k2++) {
      const start = knotStarts[k2];
      const end = knotStarts[k2 + 1];
      const countLines = [];
      let hasSearch = false;
      for (let i2 = start; i2 < end; i2++) {
        const t5 = lines[i2].trim();
        if (/^#\s*media_count\s*:/.test(t5)) countLines.push(i2);
        if (/^#\s*media\s*:/.test(t5) || /\bmedia(_video)?\s*\(/.test(t5)) hasSearch = true;
      }
      if (hasSearch) continue;
      for (const line of countLines) {
        findings.push({
          line: line + 1,
          severity: "warning",
          rule: "media-count-orphan",
          tag: "media_count",
          message: "# media_count: has no # media: search (or ~ media() call) in this knot \u2014 it sizes a description search's playlist and does nothing on its own. Put it on the beat that searches."
        });
      }
    }
    return findings;
  }
  function checkTimerIdleValues(lines) {
    const findings = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const m2 = lines[idx].trim().match(/^#\s*timer_idle\s*:\s*(.*)$/);
      if (!m2) continue;
      const line = idx + 1;
      const value = m2[1].trim();
      const arrow = value.indexOf("->");
      if (arrow < 0) {
        findings.push({
          line,
          severity: "error",
          rule: "bad-timer-idle-value",
          tag: "timer_idle",
          message: `# timer_idle: needs the gate form "N -> target" (got "${value}") \u2014 the silence clock must know where to divert. No idle timer will be created.`
        });
        continue;
      }
      const durationPart = value.slice(0, arrow).trim();
      const target = value.slice(arrow + 2).trim();
      if (durationPart && !hasVarExpansion(durationPart)) {
        if (DURATION_SUFFIX_RE.test(durationPart)) {
          findings.push({
            line,
            severity: "error",
            rule: "bad-timer-idle-value",
            tag: "timer_idle",
            message: `# timer_idle: "${durationPart}" \u2014 unit suffixes are not allowed. Tag durations are SECONDS (plain number) or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`
          });
        } else if (!NUMBER_RE2.test(durationPart) && !TIMER_DURATION_PRESETS.includes(durationPart.toLowerCase())) {
          findings.push({
            line,
            severity: "error",
            rule: "bad-timer-idle-value",
            tag: "timer_idle",
            message: `# timer_idle: "${durationPart}" is not a number of seconds or a preset (${TIMER_DURATION_PRESETS.join(", ")}).`
          });
        }
      }
      if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(target)) {
        findings.push({
          line,
          severity: "error",
          rule: "bad-timer-idle-value",
          tag: "timer_idle",
          message: `# timer_idle: divert target "${target}" is not a knot or stitch name.`
        });
      }
    }
    return findings;
  }
  function checkOutfitTransitionKnots(lines) {
    const knots = [];
    let current = null;
    const exitRe = /^->\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)$/;
    for (let idx = 0; idx < lines.length; idx++) {
      const trimmed = lines[idx].trim();
      const knotDecl = trimmed.match(/^===\s*([A-Za-z_]\w*)/);
      if (knotDecl) {
        current = {
          name: knotDecl[1],
          line: idx + 1,
          tagged: false,
          logicLines: [],
          lastContent: "",
          lastContentLine: idx + 1,
          contentLines: 0
        };
        knots.push(current);
        continue;
      }
      if (!current || !trimmed) continue;
      if (/#\s*outfit_transition\b/.test(trimmed)) current.tagged = true;
      if (/^~/.test(trimmed)) current.logicLines.push(idx + 1);
      current.lastContent = trimmed;
      current.lastContentLine = idx + 1;
      const isBeatTag = /#\s*beat(_[A-Za-z_]\w*)?\s*:/.test(trimmed);
      const isPlainProse = !trimmed.startsWith("#") && !exitRe.test(trimmed) && !/^->\s*(DONE|END)$/.test(trimmed) && !/^=/.test(trimmed) && trimmed !== "..." && !/^~/.test(trimmed);
      if (isBeatTag || isPlainProse) {
        current.contentLines++;
      }
    }
    const findings = [];
    for (const knot of knots) {
      if (!knot.tagged) continue;
      const exit = knot.lastContent.match(exitRe);
      if (!exit || exit[1] === "DONE" || exit[1] === "END") {
        findings.push({
          line: knot.lastContentLine,
          severity: "warning",
          rule: "transition-knot-exit",
          tag: "outfit_transition",
          message: `Transition knot "${knot.name}" must end with a plain unconditional "-> knot" line \u2014 that divert is the SKIP exit (a character with no transition media jumps straight there). Without it, skip fails open and the knot plays anyway.`
        });
      }
      for (const logicLine of knot.logicLines) {
        findings.push({
          line: logicLine,
          severity: "warning",
          rule: "transition-knot-logic",
          tag: "outfit_transition",
          message: `Logic inside transition knot "${knot.name}" diverges between play and skip (skipped knots execute nothing, but lines above the first content line run either way). Keep transition knots presentation-only; do state changes before or after the knot.`
        });
      }
      if (knot.contentLines === 0) {
        findings.push({
          line: knot.line,
          severity: "warning",
          rule: "transition-knot-empty",
          tag: "outfit_transition",
          message: `Transition knot "${knot.name}" has no playable content \u2014 the transition image would flash on the contentless-knot tag flush and clear immediately. Give it at least a beat or a prose line.`
        });
      }
    }
    return findings;
  }
  function checkBlockNames(source) {
    const findings = [];
    const re2 = /\/\*\s*\n([A-Z][A-Z0-9_]*):\s*\n/g;
    let match;
    while ((match = re2.exec(source)) !== null) {
      const name = match[1];
      if (BLOCK_NAMES.includes(name) || AUTHOR_BLOCK_NAMES.includes(name)) continue;
      const headerOffset = match.index + match[0].lastIndexOf(`${name}:`);
      findings.push({
        line: source.slice(0, headerOffset).split("\n").length,
        severity: "warning",
        rule: "reserved-block-name",
        message: `/* ${name}: */ \u2014 block names in capitals are reserved for the framework (built: ${BLOCK_NAMES.join(", ")}). This block is a plain comment today and does nothing; a later version may give the name a meaning. For a note of your own, write the header in lower case or use // lines.`
      });
    }
    return findings;
  }
  function checkThemesBlock(source) {
    const findings = [];
    const match = source.match(/\/\*\s*\nTHEMES:\s*\n([\s\S]*?)\*\//);
    if (!match || match.index === void 0) return findings;
    const headerLines = match[0].slice(0, match[0].indexOf(match[1])).split("\n").length - 1;
    const bodyStartLine = source.slice(0, match.index).split("\n").length + headerLines;
    const bodyLines = match[1].split("\n");
    let currentTheme = null;
    for (let i2 = 0; i2 < bodyLines.length; i2++) {
      const line = bodyLines[i2].replace(/#.*$/, "");
      if (!line.trim()) continue;
      const lineNo = bodyStartLine + i2;
      const nameMatch = line.match(/^  (\w+):\s*$/);
      if (nameMatch) {
        currentTheme = nameMatch[1];
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
      if (propMatch && currentTheme) {
        const [, key, value] = propMatch;
        const result = validateThemeProperty(key, value);
        if (!result.ok) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "bad-theme-value",
            message: `THEMES block, theme "${currentTheme}": ${key}: ${value} \u2014 ${result.message}. The property is ignored (the theme still applies).`
          });
        }
        continue;
      }
      findings.push({
        line: lineNo,
        severity: "warning",
        rule: "bad-theme-value",
        message: `THEMES block: unrecognized line "${line.trim()}" \u2014 expected a theme name at 2-space indent ("  name:") or a property at 4-space indent ("    key: value").`
      });
    }
    return findings;
  }
  function checkWheelsBlock(source) {
    const findings = [];
    const match = source.match(/\/\*\s*\nWHEELS:\s*\n([\s\S]*?)\*\//);
    if (!match || match.index === void 0) return findings;
    const headerLines = match[0].slice(0, match[0].indexOf(match[1])).split("\n").length - 1;
    const bodyStartLine = source.slice(0, match.index).split("\n").length + headerLines;
    const positionKeySet = new Set(WHEEL_POSITION_KEYS);
    const bodyLines = match[1].split("\n");
    let currentWheel = null;
    let currentIsStatic = false;
    let hintPositions = [];
    const flushStaticConflicts = () => {
      if (currentWheel && currentIsStatic) {
        for (const hint of hintPositions) {
          findings.push({
            line: hint.line,
            severity: "warning",
            rule: "bad-wheel-value",
            message: `WHEELS block, wheel "${currentWheel}": position "${hint.key}" is an unquoted LLM hint, but the wheel is static (no LLM fill) \u2014 the hint can never be realized. Quote the value to make it verbatim, or drop static.`
          });
        }
      }
      hintPositions = [];
      currentIsStatic = false;
    };
    for (let i2 = 0; i2 < bodyLines.length; i2++) {
      const line = bodyLines[i2].replace(/#.*$/, "");
      if (!line.trim()) continue;
      const lineNo = bodyStartLine + i2;
      const nameMatch = line.match(/^  (\w+):\s*$/);
      if (nameMatch) {
        flushStaticConflicts();
        currentWheel = nameMatch[1];
        continue;
      }
      const propMatch = line.match(/^    (\w+):\s*(.+?)\s*$/);
      if (propMatch && currentWheel) {
        const [, key, value] = propMatch;
        const result = validateWheelProperty(key, value);
        if (!result.ok) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "bad-wheel-value",
            message: `WHEELS block, wheel "${currentWheel}": ${key}: ${value} \u2014 ${result.message}. The property is ignored (the preset still applies).`
          });
          continue;
        }
        if (key === "static" && value.trim().toLowerCase() === "true") {
          currentIsStatic = true;
        } else if (positionKeySet.has(key) && !parseWheelPositionValue(value).verbatim) {
          hintPositions.push({ key, line: lineNo });
        }
        continue;
      }
      findings.push({
        line: lineNo,
        severity: "warning",
        rule: "bad-wheel-value",
        message: `WHEELS block: unrecognized line "${line.trim()}" \u2014 expected a wheel name at 2-space indent ("  name:") or a property at 4-space indent ("    key: value").`
      });
    }
    flushStaticConflicts();
    return findings;
  }
  function checkSlotWordOwners(source, lines) {
    const findings = [];
    const slots = new Set(parseCharacterSlots(source).map((s2) => s2.name));
    const knots = /* @__PURE__ */ new Set();
    for (const l2 of lines) {
      const m2 = l2.match(/^[ \t]*={2,}[ \t]*(?:function[ \t]+)?([A-Za-z_]\w*)/);
      if (m2) knots.add(m2[1]);
    }
    const re2 = /\{\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\}/g;
    const notVerbs = /* @__PURE__ */ new Set(["always", "sometimes", "perhaps", "afterwards", "towards", "besides", "nevertheless", "this", "yes"]);
    const verbAfter = (rest) => {
      if (/^'s\b/.test(rest)) return true;
      const word = rest.match(/^\s+([A-Za-z']+)/)?.[1]?.toLowerCase();
      if (!word || notVerbs.has(word)) return false;
      if (["is", "was", "has", "does", "isn't", "wasn't", "hasn't", "doesn't"].includes(word)) return true;
      return /^[a-z]+[^su']s$/.test(word);
    };
    lines.forEach((l2, idx) => {
      for (const m2 of l2.matchAll(re2)) {
        const [form, owner, key] = m2;
        const parsed = parseSlotWordKey(key);
        if (parsed?.role === "subject" && (owner === PLAYER_OWNER || slots.has(owner)) && verbAfter(l2.slice((m2.index ?? 0) + form.length))) {
          findings.push({
            line: idx + 1,
            severity: "warning",
            rule: "slot-word-verb-after-pronoun",
            message: `${form} is followed by a verb that only fits she/he \u2014 a they/them character reads "they is" / "they raises". Use {${owner === PLAYER_OWNER ? "_player_name" : `${owner}.first_name`}} before a present-tense verb, or a past-tense or modal verb ("${form} looked", "${form}'ll").`
          });
        }
        if (owner === PLAYER_OWNER || slots.has(owner) || knots.has(owner)) continue;
        if (!parsed) continue;
        const known = [...slots].map((s2) => `{${s2}.${key}}`).join(", ");
        findings.push({
          line: idx + 1,
          severity: "warning",
          rule: "slot-word-unknown-owner",
          message: `${form}: there is no CHARACTERS slot named "${owner}".` + (known ? ` Did you mean ${known}?` : ` Declare the slot in the CHARACTERS block.`) + ` ({${PLAYER_OWNER}.${key}} prints the player's word.)`
        });
      }
    });
    return findings;
  }
  function checkCharactersBlock(source, lines) {
    const findings = [];
    for (const issue of characterSlotIssues(source)) {
      let message = `CHARACTERS block, slot "${issue.slot}": ${issue.message}. The line is ignored.`;
      if (issue.kind === "unknown-key") {
        let best = null;
        let bestDist = Infinity;
        for (const known of CHARACTER_SLOT_KEYS) {
          const dist = editDistance2(issue.key, known);
          if (dist < bestDist) {
            bestDist = dist;
            best = known;
          }
        }
        if (best && bestDist <= Math.max(2, Math.floor(issue.key.length / 3))) {
          message += ` Did you mean "${best}"?`;
        }
      }
      findings.push({ line: issue.line, severity: "warning", rule: "bad-character-slot", message });
    }
    const slots = parseCharacterSlots(source);
    const optedIn = slots.some(
      (s2) => s2.cast !== void 0 || s2.secret !== void 0 || s2.requires !== void 0 || s2.minStages !== void 0
    );
    if (!optedIn) return findings;
    const slotNames = new Set(slots.map((s2) => s2.name));
    const onlySlot = slots.length === 1 ? slots[0].name : null;
    const declared = new Map(slots.map((s2) => [s2.name, (s2.requires?.length ?? 0) - 1]));
    const needs = /* @__PURE__ */ new Map();
    const need = (slot, level, line, cause) => {
      if (!slot || !slotNames.has(slot)) return;
      if (level <= (declared.get(slot) ?? -1)) return;
      const prev = needs.get(slot);
      if (!prev || level > prev.level) needs.set(slot, { level, line, cause });
    };
    const outfitVarRe = /\b(\w+?)_outfit_(index|count|at_start|at_end|has_transition)\b/g;
    const tagOnlyRe = /^\s*#/;
    let speaker = null;
    for (let i2 = 0; i2 < lines.length; ) {
      if (/^\s*==/.test(lines[i2])) speaker = null;
      let end = i2 + 1;
      if (tagOnlyRe.test(lines[i2])) {
        while (end < lines.length && tagOnlyRe.test(lines[end])) end++;
      }
      const tags = [];
      for (let j2 = i2; j2 < end; j2++) {
        for (const seg of extractTagSegments(lines[j2])) {
          const m2 = seg.trim().match(/^(\w+)\s*(?::\s*(.*))?$/);
          if (m2) tags.push({ key: m2[1], value: (m2[2] ?? "").trim(), line: j2 + 1 });
        }
      }
      let explicitTarget = null;
      for (const tag of tags) {
        if (tag.key === "speaker") speaker = tag.value || null;
        else if (/^outfit(_request|_menu)?_for$/.test(tag.key)) explicitTarget = tag.value || null;
      }
      const target = explicitTarget ?? speaker ?? onlySlot;
      for (const { key, value, line } of tags) {
        if (key === "outfit_transition") {
          need(value || target, 2, line, "# outfit_transition");
        } else if (key === "outfit_series") {
          need(target, 1, line, "# outfit_series:");
        } else if (key === "outfit" && value.toLowerCase() !== "none") {
          need(target, 0, line, "# outfit:");
        } else if (key === "outfit_not" || key === "outfit_menu" || key === "outfit_request") {
          need(target, 0, line, `# ${key}:`);
        }
      }
      for (let j2 = i2; j2 < end; j2++) {
        for (const match of lines[j2].matchAll(outfitVarRe)) {
          need(match[1], match[2] === "has_transition" ? 2 : 1, j2 + 1, match[0]);
        }
      }
      i2 = end;
    }
    for (const [slot, { level, line, cause }] of needs) {
      const requirement = SLOT_REQUIREMENT_LEVELS[level];
      findings.push({
        line,
        severity: "warning",
        rule: "slot-requirement-undeclared",
        message: `Slot "${slot}" relies on ${cause} here, but its CHARACTERS entry doesn't declare "requires: ${requirement}" \u2014 the launcher can't sort the characters that support it to the top. Add "requires: ${requirement}" to the slot.`
      });
    }
    return findings;
  }
  function checkHardcodedOutfitData(source, lines) {
    const findings = [];
    const playerSlots = new Set(
      parseCharacterSlots(source).filter((s2) => s2.cast !== "story").map((s2) => s2.name)
    );
    if (playerSlots.size === 0) return findings;
    const compareRe = /\b([A-Za-z_]\w*?)_(request_label|request_outfit|outfit_label|outfit)\s*(?:==|!=)\s*"([^"]*\S[^"]*)"/g;
    for (let i2 = 0; i2 < lines.length; i2++) {
      for (const m2 of lines[i2].matchAll(compareRe)) {
        const [, slot, field, literal] = m2;
        if (!playerSlots.has(slot)) continue;
        findings.push({
          line: i2 + 1,
          severity: "warning",
          rule: "outfit-hardcoded",
          message: `${slot}_${field} is compared to "${literal}" \u2014 that is one character's outfit data written into the story. Slot "${slot}" is cast by the player, so their character's outfits and series stages have different names and this branch won't match. Commit a pick with # outfit: $${slot}_request_outfit$, advance stages with # outfit_series: +1 or a transition knot, and branch on ${slot}_outfit_index / ${slot}_outfit_count / ${slot}_outfit_at_end.`
        });
      }
    }
    return findings;
  }
  function checkMonologuePlanUsage(lines) {
    const findings = [];
    const declared = /* @__PURE__ */ new Set(["END", "DONE"]);
    for (const line of lines) {
      const decl = line.trim().match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
      if (decl) declared.add(decl[2]);
    }
    const knownTarget = (target) => declared.has(target) || declared.has(target.split(".")[0]);
    const knotStarts = [0];
    for (let i2 = 0; i2 < lines.length; i2++) {
      if (/^==/.test(lines[i2].trim())) knotStarts.push(i2);
    }
    knotStarts.push(lines.length);
    for (let k2 = 0; k2 < knotStarts.length - 1; k2++) {
      const start = knotStarts[k2];
      const end = knotStarts[k2 + 1];
      let isMonologue = false;
      let maxStatements;
      let maxInterrupts;
      const segments = [];
      const newSegment = () => ({
        marks: [],
        goalLine: null,
        onGoal: null,
        onInterrupt: null,
        optionCount: 0,
        isMonologue,
        maxStatements,
        maxInterrupts
      });
      let seg = newSegment();
      for (let i2 = start; i2 < end; i2++) {
        const trimmed = lines[i2].trim();
        if (i2 > start && /^=(?!=)/.test(trimmed)) {
          segments.push(seg);
          seg = newSegment();
        }
        const m2 = trimmed.match(/^#\s*([A-Za-z_]+)\s*:\s*(.*)$/);
        if (!m2) continue;
        const key = m2[1].toLowerCase();
        const value = m2[2].trim();
        switch (key) {
          case "type":
            if (value.toLowerCase() === "monologue") isMonologue = true;
            else if (value.toLowerCase() === "conversation") isMonologue = false;
            break;
          case "mark":
            seg.marks.push({ line: i2, raw: value });
            break;
          case "max_statements": {
            const n2 = parseInt(value, 10);
            if (!isNaN(n2)) maxStatements = n2;
            break;
          }
          case "max_interrupts": {
            const n2 = parseInt(value, 10);
            if (!isNaN(n2)) maxInterrupts = n2;
            break;
          }
          case "gap":
            if (!parseGapTag(value)) {
              findings.push({
                line: i2 + 1,
                severity: "warning",
                rule: "bad-gap-value",
                tag: "gap",
                message: `# gap: ${value} \u2014 expected a duration preset (very_short, short, medium, \u2026) or seconds as a plain number (e.g. 2.5), optionally followed by "locked". No unit suffixes.`
              });
            }
            break;
          case "goal":
            seg.goalLine = i2;
            break;
          case "on_goal":
            seg.onGoal = { line: i2, raw: value };
            break;
          case "on_interrupt":
            seg.onInterrupt = { line: i2, raw: value };
            break;
          case "option":
            seg.optionCount++;
            break;
        }
        seg.isMonologue = isMonologue;
        seg.maxStatements = maxStatements;
        seg.maxInterrupts = maxInterrupts;
      }
      segments.push(seg);
      for (const s2 of segments) {
        findings.push(...checkMonologueSegment(s2, knownTarget));
      }
    }
    return findings;
  }
  function checkMonologueSegment(seg, knownTarget) {
    const findings = [];
    const { marks, goalLine, onGoal, onInterrupt, optionCount, isMonologue, maxStatements, maxInterrupts } = seg;
    {
      if (marks.length > 0 && !isMonologue) {
        findings.push({
          line: marks[0].line + 1,
          severity: "warning",
          rule: "mark-without-monologue",
          tag: "mark",
          message: "# mark: lines are a monologue outline, but this knot has no # type: monologue \u2014 the runtime ignores them. Add # type: monologue to the knot (it must be declared in every knot that monologues)."
        });
      }
      let fixed = 0;
      let unpinned = 0;
      for (const mark of marks) {
        const parsed = parseMarkTag(mark.raw);
        if (parsed.bracketError) {
          findings.push({
            line: mark.line + 1,
            severity: "warning",
            rule: "mark-bracket-syntax",
            tag: "mark",
            message: `# mark: trailing [...] does not parse as overrides (${parsed.bracketError}) \u2014 it stays part of the mark text. Use [words: N, statements: N, hold: N].`
          });
        }
        if (parsed.verbatim) fixed += 1;
        else if (parsed.statements !== void 0) fixed += parsed.statements;
        else unpinned += 1;
      }
      if (marks.length > 0 && maxStatements !== void 0 && fixed + unpinned > maxStatements) {
        findings.push({
          line: marks[0].line + 1,
          severity: "warning",
          rule: "monologue-plan-overflow",
          tag: "mark",
          message: `the outline needs at least ${fixed + unpinned} statements (${fixed} pinned/verbatim + ${unpinned} other marks) but # max_statements: is ${maxStatements} \u2014 the runtime grows the count so every mark plays. Raise # max_statements: or drop a mark.`
        });
      }
      if (onGoal && goalLine === null) {
        findings.push({
          line: onGoal.line + 1,
          severity: "warning",
          rule: "on-goal-without-goal",
          tag: "on_goal",
          message: "# on_goal: has no # goal: in this knot \u2014 nothing is judged, so the divert can never fire. Add # goal: <what the player must express>."
        });
      }
      const divertTargets = [];
      if (onGoal) {
        const d2 = onGoal.raw.match(/^->\s*([A-Za-z_][\w.]*)\s*$/);
        if (d2) divertTargets.push({ line: onGoal.line, tag: "on_goal", target: d2[1] });
      }
      if (onInterrupt) {
        const spec = classifyOnInterrupt(onInterrupt.raw);
        if (spec?.kind === "divert") divertTargets.push({ line: onInterrupt.line, tag: "on_interrupt", target: spec.knot });
        if (spec?.kind === "decide" && optionCount === 0) {
          findings.push({
            line: onInterrupt.line + 1,
            severity: "warning",
            rule: "interrupt-decide-without-options",
            tag: "on_interrupt",
            message: "# on_interrupt: decide has no # option: lines in this knot \u2014 every interjection falls to the acknowledge-and-resume lane. Add one # option: label, description -> knot per branch."
          });
        }
        if (isMonologue && (maxInterrupts === void 0 || maxInterrupts <= 0)) {
          findings.push({
            line: onInterrupt.line + 1,
            severity: "warning",
            rule: "interrupt-handler-without-budget",
            tag: "on_interrupt",
            message: "# on_interrupt: can never fire \u2014 the Interject box is hidden unless # max_interrupts: N (N > 0) is set in this knot."
          });
        }
      }
      for (const d2 of divertTargets) {
        if (!knownTarget(d2.target)) {
          findings.push({
            line: d2.line + 1,
            severity: "warning",
            rule: "monologue-divert-unknown-knot",
            tag: d2.tag,
            message: `# ${d2.tag}: -> ${d2.target} \u2014 no knot or stitch with that name is declared in this file; the exit would be dead at runtime.`
          });
        }
      }
    }
    return findings;
  }
  function checkReplyGoals(lines) {
    const findings = [];
    const declared = /* @__PURE__ */ new Set(["END", "DONE"]);
    for (const line of lines) {
      const decl = line.trim().match(/^(={2,}|=)(?!=)\s*(?:function\s+)?([^\s=(]+)/);
      if (decl) declared.add(decl[2]);
    }
    const knownTarget = (target) => target.split(".").every((part) => declared.has(part));
    const fresh = () => ({ onReply: null, options: [], speakOnce: false, monologue: false });
    const close = (seg2) => {
      if (seg2.onReply === null) return;
      if (seg2.options.length === 0) {
        findings.push({
          line: seg2.onReply + 1,
          severity: "warning",
          rule: "reply-decide-without-options",
          tag: "on_reply",
          message: "# on_reply: decide has no # option: lines beside it \u2014 there is no goal to listen for, so every line gets the ordinary reply. Add one # option: label, what the player does -> stitch per goal, on the same beat."
        });
      }
      if (seg2.speakOnce || seg2.monologue) {
        findings.push({
          line: seg2.onReply + 1,
          severity: "warning",
          rule: "reply-decide-without-conversation",
          tag: "on_reply",
          message: seg2.monologue ? "# on_reply: decide is on a monologue beat \u2014 goals are judged on the lines a player sends in a conversation. For a monologue use # max_interrupts: with # on_interrupt: decide." : "# on_reply: decide is on a speak-once beat (# max_exchanges: 0) \u2014 the player never sends a line here, so no goal can be met. Give the beat a reply budget (# max_exchanges: 5) or move the tag to the conversation beat."
        });
      }
      for (const opt of seg2.options) {
        const target = opt.value.match(/->\s*([A-Za-z_][\w.]*)\s*$/)?.[1];
        if (target && !knownTarget(target)) {
          findings.push({
            line: opt.line + 1,
            severity: "warning",
            rule: "reply-goal-unknown-target",
            tag: "option",
            message: `# option: \u2026 -> ${target} \u2014 no knot or stitch with that name is declared in this file. The goal would be met and nothing would play; the line gets the ordinary reply instead.`
          });
        }
      }
    };
    let seg = fresh();
    for (let i2 = 0; i2 < lines.length; i2++) {
      const trimmed = lines[i2].trim();
      if (/^=/.test(trimmed)) {
        close(seg);
        seg = fresh();
        continue;
      }
      const m2 = trimmed.match(/^#\s*([A-Za-z_]+)\s*:\s*(.*)$/);
      if (!m2) continue;
      const key = m2[1].toLowerCase();
      const value = m2[2].trim();
      if (key === "on_reply" && value.toLowerCase() === "decide") seg.onReply = i2;
      else if (key === "option") seg.options.push({ line: i2, value });
      else if (key === "max_exchanges") seg.speakOnce = value === "0";
      else if (key === "type") seg.monologue = value.toLowerCase() === "monologue";
    }
    close(seg);
    return findings;
  }
  function checkHudUsage(lines) {
    const findings = [];
    const declared = /* @__PURE__ */ new Set();
    for (const raw of lines) {
      const m2 = /^#\s*hud_action\s*:\s*([^,]+),/.exec(raw.trim());
      if (m2) declared.add(m2[1].trim());
    }
    const dynamic = [...declared].some((id) => id.includes("$"));
    for (let i2 = 0; i2 < lines.length; i2++) {
      const t5 = lines[i2].trim();
      const m2 = /^#\s*(hud_cooldown|hud_enable|hud_disable)\s*:\s*(.*)$/.exec(t5);
      if (!m2) continue;
      const tag = m2[1];
      const value = m2[2];
      let ids;
      if (tag === "hud_cooldown") {
        const first = value.indexOf(",");
        const id = (first < 0 ? value : value.slice(0, first)).trim();
        const rest = first < 0 ? "" : value.slice(first + 1);
        const second = rest.indexOf(",");
        const seconds = (second < 0 ? rest : rest.slice(0, second)).trim();
        const message = second < 0 ? "" : rest.slice(second + 1);
        const secondsOk = /^\d+(\.\d+)?$/.test(seconds) && Number(seconds) > 0;
        if (!id || !secondsOk) {
          findings.push({
            line: i2 + 1,
            severity: "warning",
            rule: "hud-cooldown-bad-value",
            tag,
            message: `# hud_cooldown: needs "id, seconds" or "id, seconds, message" with seconds above zero (got "${value}"). The tag is ignored at play time.`
          });
        } else if (/[{}|]/.test(message)) {
          findings.push({
            line: i2 + 1,
            severity: "warning",
            rule: "hud-cooldown-bad-value",
            tag,
            message: "# hud_cooldown: message can't contain `{`, `}` or `|` \u2014 Ink tags don't take them. Write the seconds left as [time], e.g. \"Back in [time]s\"."
          });
        }
        ids = id ? [id] : [];
      } else {
        ids = parseHudIdListForLint(value);
      }
      if (dynamic) continue;
      for (const id of ids) {
        if (id.includes("$") || declared.has(id)) continue;
        findings.push({
          line: i2 + 1,
          severity: "warning",
          rule: "hud-unknown-id",
          tag,
          message: `# ${tag}: names "${id}", but no # hud_action: in this story declares a button with that id.`
        });
      }
    }
    return findings;
  }
  function parseHudIdListForLint(value) {
    return value.split(",").map((s2) => s2.trim()).filter((s2) => s2.length > 0);
  }
  function lintInkSource(source) {
    const findings = [];
    const lines = stripComments(source);
    findings.push(...checkCharactersBlock(source, lines));
    findings.push(...checkSlotWordOwners(source, lines));
    findings.push(...checkHardcodedOutfitData(source, lines));
    findings.push(...checkOnceOnlyChoiceLoops(lines));
    findings.push(...checkFlowNameConventions(lines));
    findings.push(...checkTimerSettingsWithoutTimer(lines));
    findings.push(...checkConversationPauses(lines));
    findings.push(...checkDecideUsage(lines));
    findings.push(...checkMonologuePlanUsage(lines));
    findings.push(...checkReplyGoals(lines));
    findings.push(...checkCheckpointDeathUsage(lines));
    findings.push(...checkMediaCountUsage(lines));
    findings.push(...checkHudUsage(lines));
    findings.push(...checkTimerIdleValues(lines));
    findings.push(...checkOutfitTransitionKnots(lines));
    findings.push(...checkBlockNames(source));
    findings.push(...checkThemesBlock(source));
    findings.push(...checkWheelsBlock(source));
    const declaredThemes = new Set(Object.keys(parseThemes(source)));
    const declaredWheels = new Set(Object.keys(parseWheels(source)));
    const storyStatDeclRe = /^[ \t]*STORY_STAT[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=[ \t]*(.+?)[ \t]*$/;
    const storyStatKinds = /* @__PURE__ */ new Map();
    for (const l2 of lines) {
      const m2 = l2.match(storyStatDeclRe);
      if (m2) storyStatKinds.set(m2[1], m2[2].startsWith('"') ? "text" : "number");
    }
    const reservedExternalNames = /* @__PURE__ */ new Set([
      ...FRAMEWORK_EXTERNALS.map((e2) => e2.name),
      ...RESERVED_FUTURE_EXTERNALS.map((e2) => e2.name)
    ]);
    const allFrameworkFunctionNames = /* @__PURE__ */ new Set([
      ...reservedExternalNames,
      ...SLOT_EXTERNALS.map((e2) => e2.name),
      ...STORY_STAT_EXTERNALS.map((e2) => e2.name)
    ]);
    const familyPrefixFor = (name) => allFrameworkFunctionNames.has(name) ? void 0 : RESERVED_EXTERNAL_FAMILY_PREFIXES.find((p2) => name.startsWith(p2));
    const frameworkResultVarNames = new Set(FRAMEWORK_RESULT_VARS.map((v2) => v2.name));
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const lineNo = idx + 1;
      if (!line.trim()) continue;
      const statDecl = line.match(storyStatDeclRe);
      if (statDecl) {
        const [, statName, statDefault] = statDecl;
        const isText = /^"([^"]*)"$/.test(statDefault);
        const isNumber = /^-?\d+(?:\.\d+)?$/.test(statDefault);
        if (!isText && !isNumber) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "story-stat-bad-default",
            message: `STORY_STAT ${statName} = ${statDefault} \u2014 the default must be a number (counter) or one complete quoted string (persistent text, 1.4).`
          });
        }
        if (isText && ["times_played", "times_died", "times_completed"].includes(statName)) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "story-stat-hardcoded-text",
            message: `STORY_STAT ${statName} \u2014 this is a built-in numeric counter; declaring it with a string default shadows it confusingly. Pick another name for the text stat.`
          });
        }
        continue;
      }
      const videoCall = line.match(/~\s*media_video\(\s*(?:"([^"]*)")?/);
      if (videoCall) {
        const file = videoCall[1];
        const ext = file ? /\.([A-Za-z0-9]+)$/.exec(file.trim())?.[1].toLowerCase() : void 0;
        if (ext && IMAGE_EXTENSIONS.includes(ext)) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "media-video-not-video",
            message: `media_video("${file}") \u2014 .${ext} is an image, and media_video() only plays videos (${VIDEO_EXTENSIONS.join(", ")}). Use ~ media("${file}") for images, animated GIF/WebP included.`
          });
        }
        for (let back = idx - 1; back >= 0; back--) {
          const prev = lines[back].trim();
          if (!prev.startsWith("#") && !prev.startsWith("//")) break;
          const typeTag = prev.match(/^#\s*media_type:\s*(\S+)/);
          if (typeTag && typeTag[1].toLowerCase() !== "video") {
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "media-video-not-video",
              message: `# media_type: ${typeTag[1]} before ~ media_video() \u2014 media_video() always searches videos and ignores # media_type:. Drop the tag, or use ~ media() to search ${typeTag[1] === "photo" ? "photos" : "photos (and cycle both kinds)"}.`
            });
            break;
          }
        }
      }
      for (const m2 of line.matchAll(/~\s*pacing_pause\(\s*(-?\d+(?:\.\d+)?)\s*\)/g)) {
        const seconds = parseFloat(m2[1]);
        if (seconds > 60) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "pause-looks-like-ms",
            message: `pacing_pause(${m2[1]}) waits ${m2[1]} SECONDS \u2014 Ink time is seconds (decimals allowed). For ${seconds / 1e3} seconds write pacing_pause(${seconds / 1e3}).`
          });
        }
      }
      const statArith = line.match(/STORY_STAT\.(increment|add)\(\s*"([^"]+)"/);
      if (statArith && storyStatKinds.get(statArith[2]) === "text") {
        findings.push({
          line: lineNo,
          severity: "warning",
          rule: "story-stat-text-arith",
          message: `STORY_STAT.${statArith[1]}("${statArith[2]}") \u2014 "${statArith[2]}" is a text stat (quoted default) and cannot be incremented. Use ~ STORY_STAT.set("${statArith[2]}", ...).`
        });
      }
      const varDecl = line.match(/^[ \t]*(VAR|CONST|LIST)[ \t]+([A-Za-z_]\w*)/);
      if (varDecl) {
        const name = varDecl[2];
        const reservedPrefix = varDecl[1] === "VAR" ? reservedVarPrefixFor(name, frameworkResultVarNames) : void 0;
        if (reservedPrefix === "_") {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-var-prefix",
            message: `VAR ${name} \u2014 leading-underscore VARs belong to the framework (story metadata like _title, the _player_* identity VARs, _direction_<slot>); "${name}" is not one of them and a future release may define it. Drop the leading "_" to keep it yours.`
          });
        } else if (reservedPrefix) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-var-prefix",
            message: `VAR ${name} \u2014 the "${reservedPrefix}" prefix is reserved for framework variables; a future release may define it. Rename to avoid collisions.`
          });
        }
        if (RESERVED_IDENTIFIERS.some((id) => id.toLowerCase() === name.toLowerCase())) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-identifier",
            message: `${varDecl[1]} ${name} \u2014 "${name}" is a reserved identifier (future game primitives). Rename to avoid collisions.`
          });
        }
        continue;
      }
      const externalDecl = line.match(/^[ \t]*EXTERNAL[ \t]+([A-Za-z_]\w*)[ \t]*\(/);
      if (externalDecl) {
        const name = externalDecl[1];
        if (reservedExternalNames.has(name) || RESERVED_EXTERNAL_PREFIXES.some((p2) => name.startsWith(p2))) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-external",
            message: `EXTERNAL ${name} \u2014 this name is reserved by the framework (built-in or future feature). Rename your function.`
          });
        } else {
          const family = familyPrefixFor(name);
          if (family) {
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "reserved-function-prefix",
              message: `EXTERNAL ${name} \u2014 "${family}" is a framework function family: future Agentic Story functions are only ever added under these prefixes, and one named "${name}" would take over this name. Rename it (e.g. "my_${name}").`
            });
          }
        }
        continue;
      }
      const fnDecl = line.match(/^[ \t]*={2,}[ \t]*function[ \t]+([A-Za-z_]\w*)/);
      if (fnDecl) {
        const family = familyPrefixFor(fnDecl[1]);
        if (family) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-function-prefix",
            message: `function ${fnDecl[1]} \u2014 "${family}" is a framework function family: future Agentic Story functions are only ever added under these prefixes, and a built-in named "${fnDecl[1]}" would silently replace your function (Ink treats a same-named function as the built-in's fallback). Rename it (e.g. "my_${fnDecl[1]}").`
          });
        }
      }
      for (const segment of extractTagSegments(line)) {
        const trimmed = segment.trim();
        if (!trimmed) continue;
        const colonIndex = trimmed.indexOf(":");
        const key = (colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex)).trim().toLowerCase();
        let value = colonIndex === -1 ? "" : trimmed.slice(colonIndex + 1).trim();
        if (/^\s*[*+]/.test(line) && value.includes("]")) {
          value = value.slice(0, value.indexOf("]")).trim();
        }
        if (!key || !/^[a-z_]\w*$/.test(key)) continue;
        if (key.startsWith(AUTHOR_TAG_PREFIX)) continue;
        const entry = getTagEntry(key);
        if (!entry) {
          if (RESERVED_TAG_NAMES.includes(key)) {
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "reserved-tag",
              tag: key,
              message: `# ${key}: \u2014 this tag name is reserved for a future feature; it does nothing today. For a note of your own, start the tag with ${AUTHOR_TAG_PREFIX} (# ${AUTHOR_TAG_PREFIX}${key}:).`
            });
          } else if (RESERVED_TAG_PREFIXES.some((p2) => key.startsWith(p2))) {
            const hint = nearestKnownTag(key);
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "reserved-tag",
              tag: key,
              message: `# ${key}: \u2014 the "${RESERVED_TAG_PREFIXES.find((p2) => key.startsWith(p2))}" tag namespace is reserved for a future feature; this tag does nothing today.${hint ? ` Did you mean # ${hint}:?` : ""}`
            });
          } else if (!isKnownTag(key)) {
            const hint = nearestKnownTag(key);
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "unknown-tag",
              tag: key,
              message: `# ${key}: \u2014 not a recognized tag; it will be ignored.${hint ? ` Did you mean # ${hint}:?` : ""}`
            });
          }
          continue;
        }
        if (entry.internal) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "unknown-tag",
            tag: key,
            message: `# ${key}: \u2014 internal accumulator key; authors write the non-underscore form.`
          });
          continue;
        }
        if (entry.status === "reserved") {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "reserved-tag",
            tag: key,
            message: `# ${key}: \u2014 recognized but not built in this version; it does nothing today. The name and grammar are reserved for a future release.`
          });
          continue;
        }
        if (key === "theme" && !declaredThemes.has(value)) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "undeclared-theme",
            tag: key,
            message: declaredThemes.size === 0 ? `# theme: ${value} \u2014 no /* THEMES: */ block declares any themes in this story. The tag is ignored.` : `# theme: ${value} \u2014 not a declared theme. Declared: ${[...declaredThemes].join(", ")}. The tag is ignored (the current theme keeps).`
          });
          continue;
        }
        if (key === "wheel" && value !== "" && !declaredWheels.has(value)) {
          findings.push({
            line: lineNo,
            severity: "warning",
            rule: "undeclared-wheel",
            tag: key,
            message: declaredWheels.size === 0 ? `# wheel: ${value} \u2014 no /* WHEELS: */ block declares any wheel presets in this story. The tag is ignored (bare # wheel: resets to the auto default).` : `# wheel: ${value} \u2014 not a declared wheel preset. Declared: ${[...declaredWheels].join(", ")}. The tag is ignored (the current preset keeps).`
          });
          continue;
        }
        if (key === "wheel_slot") {
          const isChoiceLine = /^\s*[*+]/.test(line);
          if (!isChoiceLine) {
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "wheel-slot-misplaced",
              tag: key,
              message: `# wheel_slot: ${value} \u2014 this tag pins an Ink CHOICE to a wheel position and does nothing on a content line. Put it on a choice line: \`* [Get in # wheel_slot: right]\`.`
            });
            continue;
          }
          const bracketClose = line.lastIndexOf("]");
          const tagIndex = line.indexOf("wheel_slot");
          if (bracketClose !== -1 && tagIndex > bracketClose) {
            findings.push({
              line: lineNo,
              severity: "warning",
              rule: "wheel-slot-misplaced",
              tag: key,
              message: `# wheel_slot: ${value} \u2014 a tag AFTER the choice bracket \`]\` does not attach to the choice (it lands in the chosen branch's content instead). Move it inside the bracket: \`* [Get in # wheel_slot: right]\`.`
            });
            continue;
          }
        }
        checkTagValue(key, value, entry, lineNo, findings);
      }
    }
    return findings;
  }

  // src/lib/inkEngine.ts
  function parseTags(tags) {
    const result = {};
    for (const tag of tags) {
      const colonIndex = tag.indexOf(":");
      if (colonIndex === -1) {
        result[tag.trim()] = "true";
        continue;
      }
      const key = tag.slice(0, colonIndex).trim().toLowerCase();
      const value = tag.slice(colonIndex + 1).trim();
      if (key === "room") {
        result.room = value.split(",").map((s2) => s2.trim()).filter((s2) => s2.length > 0);
      } else if (key === "hud_action") {
        if (!result._hud_actions) {
          result._hud_actions = [];
        }
        result._hud_actions.push(value);
      } else if (key === "hud_disable" || key === "hud_enable" || key === "hud_cooldown") {
        const acc = key === "hud_disable" ? "_hud_disables" : key === "hud_enable" ? "_hud_enables" : "_hud_cooldowns";
        if (!result[acc]) {
          result[acc] = [];
        }
        result[acc].push(value);
        result[key] = value;
      } else if (key === "stat") {
        if (!result._stats) {
          result._stats = [];
        }
        result._stats.push(value);
        result.stat = value;
      } else if (key === "option") {
        if (!result._options) {
          result._options = [];
        }
        result._options.push(value);
        result.option = value;
      } else if (key === "mark") {
        if (!result._marks) {
          result._marks = [];
        }
        result._marks.push(value);
        result.mark = value;
      } else {
        result[key] = value;
      }
    }
    return result;
  }
  function rewriteCompileMessageLines(message, regions) {
    if (regions.length === 0) return message;
    return message.replace(/\bline (\d+)\b/g, (whole, num) => {
      const authorLine = mapCompiledLineToAuthor(parseInt(num, 10), regions);
      return authorLine === null ? `${whole} (in framework-injected preamble)` : `line ${authorLine}`;
    });
  }
  function describeUnlistedCompileFailure(thrown, inkSource) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    if (/FileHandler/i.test(message)) {
      const index = inkSource.split(/\r?\n/).findIndex((l2) => /^\s*INCLUDE/.test(l2));
      const where = index >= 0 ? `line ${index + 1}: ` : "";
      return `ERROR: ${where}INCLUDE: the loader and the compiler disagree about this story's files (internal error). Not loaded.`;
    }
    return `ERROR: ${message}`;
  }
  function compileInk(inkSource) {
    const compiler = new ue(inkSource);
    let story = null;
    let thrown = null;
    try {
      story = compiler.Compile();
    } catch (e2) {
      thrown = e2;
    }
    const errors = [...compiler.errors];
    const warnings = [...compiler.warnings];
    if (thrown !== null && errors.length === 0) {
      errors.push(describeUnlistedCompileFailure(thrown, inkSource));
    }
    return {
      success: story !== null && errors.length === 0,
      story,
      errors,
      warnings
    };
  }
  function isPassiveGateLooseEnd(warning, authorSource) {
    if (!/loose end/i.test(warning)) return false;
    const lineMatch = warning.match(/line (\d+)/);
    if (!lineMatch) return false;
    const flagged = parseInt(lineMatch[1], 10) - 1;
    const lines = authorSource.split("\n");
    if (flagged < 0 || flagged >= lines.length) return false;
    const isHeader = (line) => /^\s*={1,}\s*\w/.test(line);
    let start = flagged;
    while (start > 0 && !isHeader(lines[start])) start--;
    let end = flagged;
    while (end < lines.length - 1 && !isHeader(lines[end + 1])) end++;
    const divertingGateTag = /#\s*timer(_idle)?:[^#\n]*->/;
    const namedTimerTag = /#\s*timer:/;
    const timerFailTag = /#\s*timer_fail:[^#\n]*->/;
    let hasTimer = false;
    let hasFailDivert = false;
    for (let i2 = start; i2 <= end; i2++) {
      if (divertingGateTag.test(lines[i2])) return true;
      if (namedTimerTag.test(lines[i2])) hasTimer = true;
      if (timerFailTag.test(lines[i2])) hasFailDivert = true;
    }
    return hasTimer && hasFailDivert;
  }
  var InkEngine = class {
    constructor() {
      __publicField(this, "story", null);
      __publicField(this, "currentTags", {});
      __publicField(this, "lastKnot", null);
      // Track knot for tag clearing on divert
      __publicField(this, "lastNamedPath", null);
      // Last non-null knot(.stitch) location seen — survives ink's null-at-choice-points
      __publicField(this, "compileErrors", []);
      __publicField(this, "compileWarnings", []);
      __publicField(this, "preprocessResult", null);
      __publicField(this, "lintFindings", []);
      // Multi-file stories (inkInclude.ts): the line map of the merged source
      // (null = single file), every INCLUDE problem from the last load, and the
      // text that was linted and preprocessed (the merged source).
      __publicField(this, "mergeSegments", null);
      __publicField(this, "includeProblems", []);
      __publicField(this, "sourceText", "");
      __publicField(this, "asyncHandlers", {});
      // Keyed scene holds: while non-empty, the story is NOT "at end" even if the
      // flow ran out of content — some pending autonomous exit (a timer with a
      // divert destination) will resume it. Keyed per holder (e.g. `timer:<name>`)
      // so concurrent holds are independent: releasing one timer's hold can never
      // drop a hold another live timer still needs (the old single-boolean bug).
      // See acquireSceneHold()/releaseSceneHold() and isAtEnd().
      __publicField(this, "sceneHolds", /* @__PURE__ */ new Map());
      // Compiled story JSON, cached so peekDestinationSegment can build a shadow
      // Story instance without touching the live one. Null when unavailable
      // (ToJson failure) — peeking is then simply disabled.
      __publicField(this, "compiledJson", null);
      /**
       * Names and pronouns in story text (1.14): `{vendor.she}` compiles to a
       * call of the internal SLOT_WORD_EXTERNAL. The engine binds it itself on
       * every load (and on the peek shadow), so every host — StoryPlayer, the
       * conformance walker, playthrough tests, the checker — prints the same
       * words. Who fills a slot comes from `slotWordSource` (StoryPlayer sets it
       * from the cast characters and the player's identity); without one, the
       * default reads the CHARACTERS block and `_player_pronouns`.
       */
      __publicField(this, "slotWordSource", null);
      __publicField(this, "runDryEvent", null);
    }
    /**
     * Load a story from compiled JSON content
     */
    loadFromJson(jsonContent) {
      this.story = new ie(jsonContent);
      this.attachStoryErrorHandler();
      this.bindSlotWordExternal(this.story);
      this.currentTags = {};
      this.compileErrors = [];
      this.compileWarnings = [];
      this.lintFindings = [];
      this.mergeSegments = null;
      this.includeProblems = [];
      this.sourceText = "";
      this.compiledJson = jsonContent;
    }
    /** Supply the identity behind each slot (and `player`) for `{slot.key}`. */
    setSlotWordSource(source) {
      this.slotWordSource = source;
    }
    /** The word `{owner.key}` prints right now. Also used by `$owner.key$` in tags. */
    resolveSlotWordFor(owner, key) {
      const identity = this.slotWordSource?.(owner) ?? this.defaultSlotWordIdentity(owner);
      return resolveSlotWord(identity, key);
    }
    defaultSlotWordIdentity(owner) {
      const vars = this.story?.variablesState;
      if (owner === PLAYER_OWNER) {
        const pronouns = vars?.["_player_pronouns"];
        return { displayName: "", pronouns: typeof pronouns === "string" ? pronouns : null };
      }
      const slot = this.preprocessResult?.characterSlots.find((s2) => s2.name === owner);
      const display = vars?.[owner];
      const written = typeof display === "string" && display && display !== owner ? display : null;
      return {
        displayName: written ?? slot?.displayName ?? owner,
        firstName: slot?.firstName ?? null,
        lastName: slot?.lastName ?? null,
        pronouns: slot?.pronouns ?? null
      };
    }
    bindSlotWordExternal(story) {
      story.BindExternalFunction(
        SLOT_WORD_EXTERNAL,
        (owner, key) => this.resolveSlotWordFor(String(owner), String(key)),
        true
      );
    }
    /**
     * Register a runtime error handler on the inkjs Story.
     *
     * Without a handler, inkjs THROWS a StoryException on any runtime error.
     * We register one so that the benign "ran out of content" case does not
     * crash the player: passive timer gates (`# timer: N -> knot`) and other
     * framework-level diverts intentionally leave a knot without `-> DONE`.
     * Such a knot simply ends/holds gracefully instead of throwing. Genuine
     * structural problems are still caught at compile time via compiler.errors.
     *
     * All other runtime errors preserve the prior throw-loudly behavior;
     * warnings/author notes are logged, not thrown. (inkjs ErrorType: 0=Author,
     * 1=Warning, 2=Error — passed as the numeric `type` argument.)
     */
    attachStoryErrorHandler() {
      if (!this.story) return;
      this.story.onError = (message, type) => {
        if (/ran out of content/i.test(message)) {
          if (this.sceneHolds.size === 0) {
            this.runDryEvent = { knot: this.getCurrentKnotName() ?? this.lastKnot };
          }
          return;
        }
        if (type === void 0 || type === 2) {
          throw new Error(`[Ink runtime] ${message}`);
        }
        console.warn(`[Ink ${type === 1 ? "warning" : "note"}] ${message}`);
      };
    }
    /**
     * Load a story from Ink source code (compiles at runtime)
     *
     * Preprocesses the source to expand character.property syntax before
     * compilation.
     *
     * @param inkSource Raw Ink source code (the story's main file)
     * @param characters Optional list of character IDs (if known from story metadata)
     * @param includes The files the main file INCLUDEs, as the host resolved
     *   and read them (Rust `get_story`; `readStory` under vitest). Omit for a
     *   single-file story. A source with an INCLUDE line and no `includes`
     *   fails with a named error: this method never reads a file.
     */
    loadFromSource(inkSource, characters, includes) {
      inkSource = inkSource.replace(/\r\n?/g, "\n");
      const merge = mergeIncludes(inkSource, includes);
      this.includeProblems = merge.problems;
      this.mergeSegments = merge.segments;
      const segments = merge.segments;
      const includeErrors = merge.problems.filter((p2) => p2.severity === "error");
      const includeWarnings = merge.problems.filter((p2) => p2.severity === "warning").map((p2) => ({
        line: p2.line ?? 1,
        ...p2.file !== null ? { file: p2.file } : {},
        severity: "warning",
        rule: includeRuleFor(p2.code),
        message: describeIncludeProblem(p2)
      }));
      if (includeErrors.length > 0) {
        this.compileErrors = includeErrors.map(formatIncludeProblem);
        this.compileWarnings = [];
        this.lintFindings = includeWarnings;
        this.preprocessResult = null;
        this.sourceText = inkSource;
        this.story = null;
        this.compiledJson = null;
        this.currentTags = {};
        return false;
      }
      inkSource = merge.source;
      this.sourceText = inkSource;
      const authorSource = inkSource;
      this.lintFindings = [
        ...includeWarnings,
        ...lintInkSource(inkSource).map((finding) => this.relocateFinding(finding))
      ];
      const stringCommentErrors = checkStringLiteralComments(inkSource);
      if (stringCommentErrors.length > 0) {
        this.compileErrors = stringCommentErrors.map((e2) => relocateMessageLines(e2, segments));
        this.story = null;
        this.currentTags = {};
        return false;
      }
      if (usesExtensions(inkSource)) {
        this.preprocessResult = preprocessInk(inkSource, characters);
        this.compileWarnings = this.preprocessResult.warnings.map(
          (w2) => relocateMessageLines(w2, segments)
        );
        if (this.preprocessResult.errors.length > 0) {
          this.compileErrors = this.preprocessResult.errors.map(
            (e2) => relocateMessageLines(e2, segments)
          );
          this.story = null;
          this.currentTags = {};
          return false;
        }
        inkSource = this.preprocessResult.source;
      } else {
        this.preprocessResult = null;
      }
      const result = compileInk(inkSource);
      this.story = result.story;
      this.attachStoryErrorHandler();
      if (this.story) this.bindSlotWordExternal(this.story);
      this.compiledJson = null;
      if (result.success && this.story) {
        try {
          this.compiledJson = this.story.ToJson() ?? null;
        } catch (e2) {
          console.warn("[InkEngine] ToJson failed - destination peeking disabled:", e2);
        }
      }
      const regions = this.preprocessResult?.injectedRegions ?? [];
      this.compileErrors = result.errors.map((e2) => rewriteCompileMessageLines(e2, regions)).map((e2) => relocateMessageLines(e2, segments));
      this.compileWarnings = [
        ...this.compileWarnings,
        ...result.warnings.map((w2) => rewriteCompileMessageLines(w2, regions)).filter((w2) => !isPassiveGateLooseEnd(w2, authorSource)).map((w2) => relocateMessageLines(w2, segments))
      ];
      this.currentTags = {};
      return result.success;
    }
    /** Point a finding at the file its line came from (multi-file stories). */
    relocateFinding(finding) {
      if (this.mergeSegments === null) return finding;
      const where = locateMergedLine(this.mergeSegments, finding.line);
      return where.file === null ? { ...finding, line: where.line } : { ...finding, line: where.line, file: where.file };
    }
    /**
     * Where a 1-based line of `getSourceText()` came from. For a single-file
     * story that is the same line of the main file (`file: null`).
     */
    locateSourceLine(line) {
      return locateMergedLine(this.mergeSegments, line);
    }
    /**
     * The text the last loadFromSource() linted and preprocessed: the main
     * file, or the merged source of a multi-file story. Whole-story scans (the
     * beat/prose audit, the STUB count) read this and map their lines with
     * `locateSourceLine`.
     */
    getSourceText() {
      return this.sourceText;
    }
    /** Every INCLUDE problem from the last loadFromSource() (errors and warnings). */
    getIncludeProblems() {
      return this.includeProblems;
    }
    /**
     * Lint findings from the last loadFromSource() call (empty for
     * loadFromJson). Advisory only — see the warn-and-play policy note there.
     */
    getLintFindings() {
      return this.lintFindings;
    }
    /**
     * Get the characters the preprocessor detected in the story
     */
    getDetectedCharacters() {
      return this.preprocessResult?.characters ?? [];
    }
    /**
     * Get the variables the preprocessor declared for the story
     */
    getInjectedVariables() {
      return this.preprocessResult?.injectedVariables ?? [];
    }
    /**
     * Get character slot definitions from CHARACTERS block
     *
     * Returns slot definitions with name, description, default, and tags.
     * Empty array if no CHARACTERS block was found.
     */
    getCharacterSlots() {
      return this.preprocessResult?.characterSlots ?? [];
    }
    /**
     * Get the custom text styles declared in the STYLES block.
     *
     * Returns the raw (unresolved) declared map — callers should pass it through
     * resolveStyleMap() (textMarkup.ts) to merge built-in voices and validate.
     * Empty object when no STYLES block was found.
     */
    getTextStyles() {
      return this.preprocessResult?.textStyles ?? {};
    }
    /**
     * Get the named themes declared in the THEMES block (Agentic Ink 1.1).
     *
     * Returns the raw (unvalidated) declared map — callers should pass it
     * through resolveThemeMap() (theme.ts) to validate property values.
     * Empty object when no THEMES block was found.
     */
    getThemes() {
      return this.preprocessResult?.themes ?? {};
    }
    /**
     * Get the named wheel presets declared in the WHEELS block (Agentic Ink
     * 1.2).
     *
     * Returns the raw (unvalidated) declared map — callers should pass it
     * through resolveWheelMap() (wheel.ts) to validate property values.
     * Empty object when no WHEELS block was found.
     */
    getWheels() {
      return this.preprocessResult?.wheels ?? {};
    }
    /**
     * Get STORY_STAT declarations found by the preprocessor.
     *
     * StoryPlayer uses this list to sync mirror VARs from disk at session start.
     * Empty array when no STORY_STAT declarations exist.
     */
    getStoryStats() {
      return this.preprocessResult?.storyStats ?? [];
    }
    /**
     * Declared kind per STORY_STAT (Agentic Ink 1.4: quoted default = "text",
     * anything else = "number"). Empty object when none are declared.
     */
    getStoryStatKinds() {
      return this.preprocessResult?.storyStatKinds ?? {};
    }
    /**
     * Bind a synchronous external function to the story
     *
     * Used for stat-reading functions like standing(), willing(), stat()
     * These are synchronous because they just read from in-memory state.
     */
    bindExternalFunction(funcName, handler) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      if (this.standsDown(funcName)) return;
      this.story.BindExternalFunction(funcName, handler, false);
    }
    /**
     * True for a framework function added after 2.0 whose name this story
     * defines itself (a function, knot or stitch). The story's own name wins,
     * so no handler may be bound to it.
     */
    standsDown(funcName) {
      return this.preprocessResult?.yieldedExternals.includes(funcName) ?? false;
    }
    /**
     * Get compilation errors (if any)
     */
    getCompileErrors() {
      return this.compileErrors;
    }
    /**
     * Get compilation warnings (if any)
     */
    getCompileWarnings() {
      return this.compileWarnings;
    }
    /**
     * Check if a story is loaded
     */
    isLoaded() {
      return this.story !== null;
    }
    /**
     * Get the current story state as JSON (for saving)
     */
    getState() {
      if (!this.story) return null;
      return this.story.state.toJson();
    }
    /**
     * Load story state from JSON (for loading saves)
     */
    loadState(stateJson) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      this.story.state.LoadJson(stateJson);
    }
    /**
     * Reset the story to the beginning
     */
    reset() {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      this.story.ResetState();
      this.currentTags = {};
      this.lastKnot = null;
      this.lastNamedPath = null;
    }
    /**
     * Get current knot name from path — author-named knots only.
     *
     * Ink's current/previous path can point at internal containers (the root
     * container "0" during the opening divert, weave containers like "g-0"),
     * and both go null when flow runs dry (loose end under a timer-gate hold).
     * Treating "0" as a knot name poisoned lastKnot and made the next same-knot
     * jump look like a knot change (wiping sticky tags). Named-prefix parsing
     * plus the fork's lastContentPathString (survives dry-outs) fix both.
     */
    getCurrentKnotName() {
      const named = this.currentNamedPath();
      return named ? named.split(".")[0] : null;
    }
    /**
     * Current author-named location "knot[.stitch]" — from the live pointer if
     * it's inside named content, else from the last container content actually
     * executed in (fork addition: survives dry-outs and choice rests).
     */
    currentNamedPath() {
      return this.namedPathPrefix(this.getCurrentPath()) ?? this.namedPathPrefix(this.story?.lastContentPathString ?? null);
    }
    /**
     * Leading run of author-named path segments — "knot", "knot.stitch", or null.
     * Ink internal paths look like "knot.stitch.0.c-0"; named knots/stitches are
     * valid identifiers while gathers/weaves/choices are numeric or "c-0"/"g-0".
     * We keep the leading identifiers and stop at the first non-identifier, so a
     * named stitch surfaces (unlike getCurrentKnotName, which drops it).
     *
     * NOTE — this letter-first rule is STRICTER than Ink's compiler, which also
     * accepts digit-leading names (e.g. `4a`) as long as they aren't purely
     * numeric. Such names compile but fold into their parent here, so they are
     * invisible to name-based features. Authoring-time guard: the `bad-knot-name`
     * lint (inkLint.ts) warns on them.
     *
     * Possible later change: relax to the compiler's rule
     * (`[A-Za-z0-9_]+` that isn't all-digits) so digit-leading names just work.
     * It's safe against the internal segments (indices are all-digit, weave/choice
     * are hyphenated — neither is a digit-leading identifier), but this regex is
     * SHARED with getCurrentKnotName, which gates knot-change detection, sticky-
     * tag wipes, exchange resets, timer ownerPath/scope, memory keys and
     * addressing — so it needs a regression pass across all of those, and it is
     * only partial parity until non-ASCII identifiers are handled too.
     */
    namedPathPrefix(path) {
      if (!path) return null;
      const named = [];
      for (const seg of path.split(".")) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg)) break;
        named.push(seg);
      }
      return named.length > 0 ? named.join(".") : null;
    }
    /**
     * Current knot(.stitch) location for Flow logging. Unlike getCurrentKnotName
     * this includes the stitch and never returns null while a story is running:
     * ink nulls currentPathString at choice points, so we fall back to the last
     * named location captured during continue()/continueAsync().
     */
    getCurrentStitchPath() {
      return this.currentNamedPath() ?? this.lastNamedPath;
    }
    /**
     * Get current tags (parsed from most recent Continue)
     */
    getCurrentTags() {
      return { ...this.currentTags };
    }
    /**
     * Check if the story can continue
     */
    canContinue() {
      return this.story?.canContinue ?? false;
    }
    /**
     * Check if the story has reached an end
     */
    isAtEnd() {
      if (!this.story) return true;
      if (this.story.isPausedOnAsyncFunction) return false;
      if (this.sceneHolds.size > 0) return false;
      return !this.story.canContinue && this.story.currentChoices.length === 0;
    }
    /**
     * Hold the scene open under `key` until the matching pending autonomous
     * exit (a timer that will divert) resumes flow. While ANY hold is active,
     * isAtEnd() reports false. Keys are per-holder (`timer:<name>`) so
     * concurrent holds release independently.
     */
    acquireSceneHold(key, reason) {
      this.sceneHolds.set(key, reason);
      this.runDryEvent = null;
    }
    /** Release one holder's scene hold. Other live holds keep the scene open. */
    releaseSceneHold(key) {
      this.sceneHolds.delete(key);
    }
    /** Release every scene hold (all timers stopped / story shutdown). */
    clearSceneHolds() {
      this.sceneHolds.clear();
    }
    /** Active scene holds (key → reason), for logging/diagnostics. */
    getSceneHolds() {
      return this.sceneHolds;
    }
    /**
     * One-shot: the "ran out of content" event recorded by the runtime error
     * handler (null if the story didn't run dry, or a timer gate made the
     * dry-out intentional). StoryPlayer consumes this at story end to surface
     * an author-facing warning naming the knot that died.
     */
    consumeRunDryEvent() {
      const event = this.runDryEvent;
      this.runDryEvent = null;
      return event;
    }
    /**
     * Get current choices
     */
    getChoices() {
      if (!this.story) return [];
      return this.story.currentChoices.map((choice) => ({
        index: choice.index,
        text: choice.text,
        tags: choice.tags || []
      }));
    }
    /**
     * Continue the story and get the next content
     * Returns raw content - caller decides what to do with it
     */
    continue() {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      if (!this.story.canContinue) {
        return this.buildStoryContent("");
      }
      const lineKnot = this.getCurrentKnotName();
      const lineNamedPath = this.namedPathPrefix(this.getCurrentPath());
      const text = this.story.Continue() || "";
      const currentKnot = this.getCurrentKnotName() ?? lineKnot;
      if (currentKnot !== this.lastKnot) {
        this.currentTags = {};
        this.lastKnot = currentKnot;
      }
      this.lastNamedPath = this.namedPathPrefix(this.getCurrentPath()) ?? lineNamedPath ?? this.lastNamedPath;
      const lineTags = this.story.currentTags || [];
      const parsedTags = this.expandTagValues(parseTags(lineTags));
      this.currentTags = { ...this.currentTags, ...parsedTags };
      const result = this.buildStoryContent(text.trim(), parsedTags);
      this.clearPerBeatTags();
      return result;
    }
    /**
     * Clear per-beat tags after each continue() call.
     * Sticky tags (speaker, media, room, etc.) are preserved.
     */
    clearPerBeatTags() {
      for (const tag of PER_BEAT_TAGS) {
        delete this.currentTags[tag];
      }
      for (const key of Object.keys(this.currentTags)) {
        if (key.startsWith("beat_")) {
          delete this.currentTags[key];
        }
      }
    }
    /**
     * Clear tags matching a prefix. Used by media() handler to consume
     * media_* tags after reading them (since they're not in PER_BEAT_TAGS).
     */
    clearTagsByPrefix(prefix) {
      for (const key of Object.keys(this.currentTags)) {
        if (key.startsWith(prefix)) {
          delete this.currentTags[key];
        }
      }
    }
    /**
     * Build StoryContent (minimal - no flow state)
     */
    buildStoryContent(text, lineTags = {}) {
      return {
        text,
        tags: { ...this.currentTags },
        lineTags: { ...lineTags },
        choices: this.getChoices(),
        canContinue: this.canContinue(),
        isEnd: this.isAtEnd(),
        currentKnot: this.getCurrentKnotName(),
        namedPathsTraversed: this.drainNamedPathsTraversed()
      };
    }
    /**
     * Drain the fork's per-Continue container-visit record into author-named
     * locations (consecutive duplicates dropped). Draining here — once per
     * built segment — keeps each StoryContent's traversal list scoped to the
     * step(s) that produced it, including the steps a paused async segment ran
     * before its pause.
     */
    drainNamedPathsTraversed() {
      const raw = this.story?.visitedContentPathsThisContinue;
      if (!raw || raw.length === 0) return [];
      const named = [];
      for (const path of raw.splice(0)) {
        const prefix = this.namedPathPrefix(path);
        if (prefix && named[named.length - 1] !== prefix) named.push(prefix);
      }
      return named;
    }
    /**
     * Register an async external function handler
     *
     * These handlers are called when the story invokes the corresponding
     * external function. The story execution pauses until the handler resolves.
     *
     * @param funcName Name of the external function (e.g., "dialogue_text")
     * @param handler Async function to handle the call
     */
    registerAsyncHandler(funcName, handler) {
      this.asyncHandlers[funcName] = handler;
    }
    /**
     * Bind all registered async handlers to the story
     *
     * Call this after loading the story but before continuing.
     */
    bindAsyncHandlers() {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      for (const [funcName, handler] of Object.entries(this.asyncHandlers)) {
        if (handler && !this.standsDown(funcName)) {
          this.story.BindExternalFunctionAsync(funcName, handler, false);
        }
      }
    }
    /**
     * Check if story is paused waiting for async function
     */
    isPausedOnAsync() {
      return this.story?.isPausedOnAsyncFunction ?? false;
    }
    /**
     * Get the name of the async function we're waiting on
     */
    getPendingAsyncFunction() {
      return this.story?.pendingAsyncFunctionName ?? null;
    }
    /**
     * Get the arguments for the pending async function
     */
    getPendingAsyncArgs() {
      return this.story?.pendingAsyncFunctionArgs ?? null;
    }
    /**
     * Continue the story with async external function support
     *
     * This handles async functions (dialogue_text, media, hud_route, …) by:
     * 1. Detecting when story is paused on async
     * 2. Calling the registered handler
     * 3. Resuming with the result
     *
     * Returns after each Continue() - caller loops until stable point.
     */
    async continueAsync() {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      while (this.story.isPausedOnAsyncFunction) {
        const funcName = this.story.pendingAsyncFunctionName;
        const args = this.story.pendingAsyncFunctionArgs;
        const handler = this.asyncHandlers[funcName];
        if (!handler) {
          throw new Error(`No handler registered for async function: ${funcName}`);
        }
        const result2 = await handler(...args);
        this.story.ResumeFromAsyncFunction(result2);
      }
      if (!this.story.canContinue) {
        return this.buildStoryContent("", {});
      }
      const lineKnot = this.getCurrentKnotName();
      const lineNamedPath = this.namedPathPrefix(this.getCurrentPath());
      const text = this.story.Continue() || "";
      const currentKnot = this.getCurrentKnotName() ?? lineKnot;
      if (currentKnot !== this.lastKnot) {
        this.currentTags = {};
        this.lastKnot = currentKnot;
      }
      this.lastNamedPath = this.namedPathPrefix(this.getCurrentPath()) ?? lineNamedPath ?? this.lastNamedPath;
      const lineTags = this.story.currentTags || [];
      const parsedTags = this.expandTagValues(parseTags(lineTags));
      this.currentTags = { ...this.currentTags, ...parsedTags };
      const result = this.buildStoryContent(text.trim(), parsedTags);
      this.clearPerBeatTags();
      return result;
    }
    /**
     * Force jump to a knot (used for after_exchanges hard cut)
     */
    jumpToKnot(knotName, opts) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      const resolvedTarget = this.resolveJumpTarget(knotName);
      this.story.ChoosePathString(resolvedTarget);
      if (opts?.ownStep) this.story.ArmStitchExitTagFlush();
      const newKnot = this.getCurrentKnotName() ?? this.lastKnot;
      if (newKnot !== this.lastKnot) {
        this.currentTags = {};
        this.lastKnot = newKnot;
      }
      this.lastNamedPath = this.namedPathPrefix(this.getCurrentPath()) ?? this.lastNamedPath;
    }
    /**
     * Side-effect-free peek at a destination: build a SHADOW Story from the
     * cached compiled JSON + the live state snapshot, jump it to `destPath`,
     * and collect the destination's first segment (text + tags) without
     * touching the live story, its observers, or its error handlers.
     *
     * Used by deterministic speculation (pre-generating the next beat while
     * the player idles). Sync externals (read-only stat getters) come from the
     * caller; every registered async external is bound as a no-op whose PAUSE
     * is itself the stop signal — the shadow never resumes past a framework
     * call, so nothing framework-visible can happen.
     *
     * Returns null when peeking is unavailable (no compiled JSON, bad dest,
     * shadow error). Destination logic that draws randomness (RANDOM(),
     * shuffles) may diverge from the real playthrough — callers must treat the
     * result as a HINT and re-validate at consumption time (the speculation
     * cache key does this by construction).
     */
    peekDestinationSegment(target, syncExternals = {}) {
      if (!this.story || !this.compiledJson) return null;
      const label = "dest" in target ? target.dest : `choice #${target.choiceIndex}`;
      let shadow;
      try {
        shadow = new ie(this.compiledJson);
        shadow.onError = () => {
        };
        const slotGetterDefaults = {
          standing: () => 0,
          willing: () => 0,
          familiar: () => 0,
          stat: () => 0
        };
        for (const [name, handler] of Object.entries({ ...slotGetterDefaults, ...syncExternals })) {
          shadow.BindExternalFunction(name, handler, false);
        }
        if (!(SLOT_WORD_EXTERNAL in syncExternals)) this.bindSlotWordExternal(shadow);
        const asyncNames = /* @__PURE__ */ new Set([
          ...FRAMEWORK_EXTERNALS.map((e2) => e2.name),
          ...Object.keys(this.asyncHandlers)
        ]);
        for (const name of asyncNames) {
          if (name in slotGetterDefaults || name in syncExternals) continue;
          if (this.standsDown(name)) continue;
          shadow.BindExternalFunctionAsync(name, async () => "", false);
        }
        shadow.state.LoadJson(this.story.state.toJson());
        if ("dest" in target) {
          shadow.ChoosePathString(this.resolveJumpTarget(target.dest));
        } else {
          if (target.choiceIndex < 0 || target.choiceIndex >= shadow.currentChoices.length) {
            return null;
          }
          shadow.ChooseChoiceIndex(target.choiceIndex);
        }
      } catch (e2) {
        console.warn(`[InkEngine] peekDestinationSegment(${label}) failed:`, e2);
        return null;
      }
      const text = [];
      let tags = {};
      const expand = (value) => value.replace(/\$(\w+)\$/g, (match, varName) => {
        const v2 = shadow.variablesState[varName];
        return v2 !== void 0 && v2 !== null ? String(v2) : match;
      });
      const snapshotVars = () => {
        const vars = {};
        for (const name of Object.keys(shadow.variablesState)) {
          if (name.startsWith("_") || name.includes(".")) continue;
          const value = shadow.variablesState[name];
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            vars[name] = value;
          }
        }
        return vars;
      };
      const expandTags = (parsed) => {
        const out = { ...parsed };
        for (const key of Object.keys(out)) {
          const isExpandable = EXPANDABLE_TAG_KEYS.has(key) || key.startsWith("beat_") || key.startsWith("direction_");
          const val = out[key];
          if (isExpandable && typeof val === "string") {
            out[key] = expand(val);
          }
        }
        if (Array.isArray(out._marks)) {
          out._marks = out._marks.map((m2) => expand(m2));
        }
        return out;
      };
      let arrivedPath = null;
      const noteArrival = () => {
        const named = this.namedPathPrefix(
          shadow.state.currentPathString ?? shadow.state.previousPathString ?? null
        );
        if (named) arrivedPath = named;
      };
      noteArrival();
      const MAX_PEEK_STEPS = 20;
      try {
        for (let step = 0; step < MAX_PEEK_STEPS; step++) {
          if (shadow.isPausedOnAsyncFunction) {
            return { text, tags, stoppedOn: "async", vars: snapshotVars(), arrivedPath };
          }
          if (!shadow.canContinue) {
            return { text, tags, stoppedOn: shadow.currentChoices.length > 0 ? "choices" : "end", vars: snapshotVars(), arrivedPath };
          }
          const line = (shadow.Continue() || "").trim();
          noteArrival();
          const parsed = expandTags(parseTags(shadow.currentTags || []));
          tags = { ...tags, ...parsed };
          if (line === "...") {
            return { text, tags, stoppedOn: "pause", vars: snapshotVars(), arrivedPath };
          }
          if (line.length > 0) text.push(expand(line));
          if (parsed.beat !== void 0) {
            return { text, tags, stoppedOn: "beat", vars: snapshotVars(), arrivedPath };
          }
        }
      } catch (e2) {
        console.warn(`[InkEngine] peekDestinationSegment(${label}) errored mid-walk:`, e2);
        return null;
      }
      return { text, tags, stoppedOn: "cap", vars: snapshotVars(), arrivedPath };
    }
    resolveJumpTarget(target) {
      const trimmedTarget = target.trim();
      if (!trimmedTarget || !this.story) return trimmedTarget;
      const candidates = /* @__PURE__ */ new Set();
      const currentPath = this.getCurrentPath();
      const currentKnot = this.getCurrentKnotName();
      if (!trimmedTarget.includes(".")) {
        const namedPaths = this.findNamedPaths(trimmedTarget);
        for (const namedPath of namedPaths) {
          if (currentPath && (namedPath === currentPath || namedPath.startsWith(`${currentPath}.`))) {
            candidates.add(namedPath);
          }
        }
        for (const namedPath of namedPaths) {
          if (currentKnot && (namedPath === currentKnot || namedPath.startsWith(`${currentKnot}.`))) {
            candidates.add(namedPath);
          }
        }
        for (const namedPath of namedPaths) {
          candidates.add(namedPath);
        }
      }
      candidates.add(trimmedTarget);
      for (const candidate of candidates) {
        return candidate;
      }
      return trimmedTarget;
    }
    findNamedPaths(targetName) {
      if (!this.story) return [];
      const isInkContainer = (value) => {
        return !!value && typeof value === "object" && "namedContent" in value && "content" in value && "path" in value;
      };
      const visited = /* @__PURE__ */ new Set();
      const matches = /* @__PURE__ */ new Set();
      const walk = (container) => {
        if (visited.has(container)) return;
        visited.add(container);
        if (container.name === targetName) {
          matches.add(container.path.toString());
        }
        for (const value of container.namedContent.values()) {
          if (isInkContainer(value)) {
            walk(value);
          }
        }
        for (const child of container.content) {
          if (isInkContainer(child)) {
            walk(child);
          }
        }
      };
      walk(this.story.mainContentContainer);
      return Array.from(matches);
    }
    /**
     * Make a choice by index
     */
    choose(index) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      if (index < 0 || index >= this.story.currentChoices.length) {
        throw new Error(`Invalid choice index: ${index}`);
      }
      this.lastKnot = this.getCurrentKnotName() ?? this.lastKnot;
      this.story.ChooseChoiceIndex(index);
    }
    /**
     * Get a story variable value
     */
    getVariable(name) {
      if (!this.story) return null;
      const value = this.story.variablesState[name];
      return value ?? null;
    }
    /**
     * Set a story variable value
     */
    setVariable(name, value) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      this.story.variablesState[name] = value;
    }
    /**
     * Get all story variables (non-metadata, non-internal)
     * Returns variables like player_name, story_location, etc.
     */
    getStoryVariables() {
      if (!this.story) return {};
      const variables = {};
      const allVars = Object.keys(this.story.variablesState);
      for (const name of allVars) {
        if (name.startsWith("_")) continue;
        if (name.includes(".")) continue;
        const value = this.story.variablesState[name];
        if (value !== void 0 && value !== null) {
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            variables[name] = value;
          }
        }
      }
      return variables;
    }
    /**
     * Expand variable references in text using current story variables.
     * Replaces $variable_name$ patterns with their actual values.
     *
     * Note: We use $var$ syntax instead of {var} because Ink's {var} syntax
     * doesn't work inside tags (# beat:, etc). The Ink parser treats {var}
     * as expressions in tags, causing truncation or parse errors.
     */
    expandVariables(text) {
      if (!this.story) return text;
      return text.replace(/\$(\w+)(?:\.(\w+))?\$/g, (match, varName, key) => {
        if (key !== void 0) {
          const known = varName === PLAYER_OWNER || this.preprocessResult?.characterSlots.some((s2) => s2.name === varName);
          const parsed = parseSlotWordKey(key);
          if (!known || !parsed || varName === PLAYER_OWNER && parsed.kind !== "pronoun") return match;
          return this.resolveSlotWordFor(varName, key);
        }
        const value = this.story.variablesState[varName];
        if (value !== void 0 && value !== null) {
          return String(value);
        }
        return match;
      });
    }
    /**
     * Expand $var$ patterns in prose tag values (media, beat, scene, sfx, etc.).
     * Called immediately after parseTags() so all downstream tag readers see
     * expanded values. Structural tags (max_exchanges, timer_style, etc.) are
     * left untouched — see EXPANDABLE_TAG_KEYS.
     */
    expandTagValues(tags) {
      if (!this.story) return tags;
      const out = { ...tags };
      for (const key of EXPANDABLE_TAG_KEYS) {
        const val = out[key];
        if (typeof val === "string") {
          out[key] = this.expandVariables(val);
        }
      }
      if (Array.isArray(out.room)) {
        out.room = out.room.map((token) => this.expandVariables(token)).flatMap((token) => token.split(",")).map((token) => token.trim()).filter((token) => token.length > 0);
      }
      if (Array.isArray(out._marks)) {
        out._marks = out._marks.map((m2) => this.expandVariables(m2));
      }
      for (const key of Object.keys(out)) {
        if (key.startsWith("beat_") || key.startsWith("direction_")) {
          const val = out[key];
          if (typeof val === "string") {
            out[key] = this.expandVariables(val);
          }
        }
      }
      return out;
    }
    /**
     * Story metadata VARs (`_title`, `_memory_scope`, …) keyed WITHOUT the
     * leading underscore. The key list is the registry's STORY_METADATA_VARS —
     * the same list the Rust launcher parser is pinned to.
     */
    getMetadata() {
      if (!this.story) return {};
      const metadata = {};
      for (const { name } of STORY_METADATA_VARS) {
        const value = this.story.variablesState[name];
        if (value !== void 0 && value !== null) {
          metadata[name.slice(1)] = String(value);
        }
      }
      return metadata;
    }
    /**
     * Observe a variable for changes
     */
    observeVariable(name, callback) {
      if (!this.story) {
        throw new Error("No story loaded");
      }
      this.story.ObserveVariable(name, callback);
    }
    /**
     * Get current path in the story (for debugging)
     */
    getCurrentPath() {
      if (!this.story) return null;
      return this.story.state.currentPathString ?? this.story.state.previousPathString ?? null;
    }
  };

  // src/lib/inkAudit.ts
  var SCENE_HEADER = /^(===|=) /;
  var AUDIT_OK = /\/\/\s*audit-ok:\s*beat-prose/;
  var STRUCTURAL = /^(#|-|~|\{|\})|^VAR |^CONST |^LIST |^STORY_STAT /;
  var CONVERSATION_TAG = /^#\s*max_exchanges:\s*(infinite|[1-9])|^#\s*llm_scoring:\s*true/;
  function auditInkSource(source) {
    const findings = [];
    let scene = "";
    let beatLine = 0;
    let proseLine = 0;
    let ok = false;
    let conversation = false;
    const reset = () => {
      beatLine = 0;
      proseLine = 0;
      ok = false;
      conversation = false;
    };
    const flush = () => {
      if (scene && beatLine && proseLine && !ok && !conversation) {
        findings.push({ beatLine, proseLine, scene });
      }
      reset();
    };
    const lines = source.split("\n");
    for (let i2 = 0; i2 < lines.length; i2++) {
      const raw = lines[i2];
      const lineNo = i2 + 1;
      if (SCENE_HEADER.test(raw)) {
        flush();
        scene = raw;
        continue;
      }
      if (/^# beat:/.test(raw) && !beatLine) beatLine = lineNo;
      const l2 = raw.replace(/^\s+/, "");
      if (AUDIT_OK.test(l2)) {
        ok = true;
        continue;
      }
      if (l2 === "" || l2.startsWith("//")) continue;
      if (l2 === "...") {
        if (beatLine && proseLine && !ok && !conversation) {
          findings.push({ beatLine, proseLine, scene });
        }
        reset();
        continue;
      }
      if (/^[+*]/.test(l2)) {
        reset();
        continue;
      }
      if (CONVERSATION_TAG.test(l2)) conversation = true;
      if (STRUCTURAL.test(l2) || l2 === "*/") continue;
      if (!proseLine) proseLine = lineNo;
    }
    flush();
    return findings;
  }

  // src/lib/inkCheck.ts
  var STUB_LINE = /^\s*STUB:/;
  function countStubLines(source) {
    let count = 0;
    let inBlockComment = false;
    for (const line of source.split("\n")) {
      if (inBlockComment) {
        if (line.includes("*/")) inBlockComment = false;
        continue;
      }
      if (/^\s*\/\*/.test(line) && !line.includes("*/")) {
        inBlockComment = true;
        continue;
      }
      if (STUB_LINE.test(line)) count++;
    }
    return count;
  }
  function helpIdFor(rule) {
    if (rule === "compile-error") return void 0;
    if (rule === "beat-prose-segment") return void 0;
    return `diagnostics/${rule}.md`;
  }
  var COMPILE_LINE = /(?:'([^']+)' )?line (\d+)/;
  function checkStorySource(source, includes) {
    const diagnostics = [];
    const engine = new InkEngine();
    let compiled = false;
    try {
      compiled = engine.loadFromSource(source, void 0, includes);
    } catch (e2) {
      diagnostics.push({
        rule: "compile-error",
        severity: "error",
        line: null,
        message: e2 instanceof Error ? e2.message : String(e2)
      });
    }
    const includeErrors = engine.getIncludeProblems().filter((p2) => p2.severity === "error");
    for (const problem2 of includeErrors) {
      const rule = includeRuleFor(problem2.code);
      diagnostics.push({
        rule,
        severity: "error",
        line: problem2.line,
        ...problem2.file !== null ? { file: problem2.file } : {},
        message: describeIncludeProblem(problem2),
        helpId: helpIdFor(rule)
      });
    }
    const includeErrorTexts = new Set(includeErrors.map(formatIncludeProblem));
    for (const err of engine.getCompileErrors()) {
      if (includeErrorTexts.has(err)) continue;
      const match = err.match(COMPILE_LINE);
      diagnostics.push({
        rule: "compile-error",
        severity: "error",
        line: match ? parseInt(match[2], 10) : null,
        ...match?.[1] ? { file: match[1] } : {},
        message: err
      });
    }
    for (const finding of engine.getLintFindings()) {
      diagnostics.push({
        rule: finding.rule,
        severity: finding.severity,
        line: finding.line,
        ...finding.file ? { file: finding.file } : {},
        message: finding.message,
        helpId: helpIdFor(finding.rule)
      });
    }
    const storyText = engine.getSourceText() || source;
    for (const finding of auditInkSource(storyText)) {
      const beat = engine.locateSourceLine(finding.beatLine);
      const prose = engine.locateSourceLine(finding.proseLine);
      diagnostics.push({
        rule: "beat-prose-segment",
        severity: "warning",
        line: beat.line,
        ...beat.file !== null ? { file: beat.file } : {},
        message: `Beat and authored prose share one segment (${finding.scene.trim()}: beat@${beat.line}, prose@${prose.line}) \u2014 legal, but each piece costs the player a tap, and monologue beats are not covered. If the tap is the rhythm you want, mark it with \`// audit-ok: beat-prose\` inside the segment. If it isn't, fold the line into the beat's direction or move it to its own scene. For a one-line beat (\`# max_exchanges: 0\`) a \`...\` between beat and prose also separates them \u2014 but a \`...\` after a conversation beat waits for the conversation to end first.`
      });
    }
    const errors = diagnostics.filter((d2) => d2.severity === "error").length;
    const warnings = diagnostics.filter((d2) => d2.severity === "warning").length;
    return { compiled, diagnostics, errors, warnings, stubs: countStubLines(storyText) };
  }
  function diagnosticPath(fileName, file) {
    if (!file) return fileName;
    const cut = Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\"));
    return cut === -1 ? file : `${fileName.slice(0, cut + 1)}${file}`;
  }
  function checkExitCode(result, strict) {
    if (!result.compiled || result.errors > 0) return 1;
    if (strict && result.warnings > 0) return 1;
    return 0;
  }
  function formatCheckReport(fileName, result, strict) {
    const lines = [];
    for (const d2 of result.diagnostics) {
      const path = diagnosticPath(fileName, d2.file);
      const loc = d2.line === null ? path : `${path}:${d2.line}`;
      const help = d2.helpId ? `  (help: ${d2.helpId})` : "";
      lines.push(`${d2.severity.toUpperCase()} [${d2.rule}] ${loc}: ${d2.message}${help}`);
    }
    const verdict = checkExitCode(result, strict) === 0 ? result.warnings > 0 ? `PASS with ${result.warnings} warning(s)` : "PASS" : "FAIL";
    lines.push(
      `${fileName}: ${verdict} \u2014 compiled=${result.compiled}, errors=${result.errors}, warnings=${result.warnings}${strict ? " (strict)" : ""}`
    );
    if (result.stubs > 0) {
      lines.push(
        `${fileName}: ${result.stubs} STUB line(s) remain \u2014 structure pass, dialogue not added yet (not an error)`
      );
    }
    return lines.join("\n");
  }

  // src-tauri/checker/js/entry.ts
  function runCheckCli(source, fileName, strict, json, includesJson) {
    const includes = JSON.parse(includesJson);
    const result = checkStorySource(source, includes);
    const exitCode = checkExitCode(result, strict);
    const output = json ? JSON.stringify({ file: fileName, strict, ...result, exitCode }) : formatCheckReport(fileName, result, strict);
    return { output, exitCode };
  }
  globalThis.__agenticCheckCli = (source, fileName, strict, json, includesJson) => JSON.stringify(runCheckCli(source, fileName, strict, json, includesJson));
})();
