// The figure filter pandoc runs on every chapter (see ../pandoc.js), kept as a
// JS string so a browser worker can hand it to pandoc.wasm without fetching it.
// It is Lua: pandoc runs it with --lua-filter.
export default String.raw`-- Numbers formal figures and resolves references to them, standing in for
-- pandoc-crossref (which has no WebAssembly build). Matches the HTML that
-- "--filter=pandoc-crossref -M linkReferences=true -M nameInLink=true"
-- produced for Availabooks chapters, which html.js's prefixFigureNumbers and
-- collectFigureNumbers read:
--
--   ![Caption](x.png){#fig:id}  ->  <figure id="fig:id"> with the caption and
--                                   the image's alt text both starting "Figure N: "
--   [@fig:id]                   ->  <a href="#fig:id">fig. N</a>
--   [@Fig:id]                   ->  <a href="#fig:id">Fig. N</a>
--   [-@fig:id]                  ->  <a href="#fig:id">N</a>
--   [see @fig:id, p. 3]         ->  <a href="#fig:id">see N, p. 3</a>
--   [@fig:a; @fig:b]            ->  figs. <a href="#fig:a">1</a>, <a href="#fig:b">2</a>
--   [@fig:nope]                 ->  fig. <strong>¿fig:nope?</strong>
--
-- Numbering is per chapter (each chapter is its own pandoc run), in document
-- order. Only figures are handled: no book uses table, equation or section
-- references.

local numbers = {}
local NBSP = "\194\160" -- U+00A0: crossref joins "fig." and the number with a no-break space

local function is_fig_id(id)
  return id:match("^[Ff]ig:") ~= nil
end

local function label(n)
  return { pandoc.Str("Figure"), pandoc.Space(), pandoc.Str(tostring(n) .. ":"), pandoc.Space() }
end

local function prepend(prefix, inlines)
  local out = pandoc.List(prefix)
  out:extend(inlines)
  return out
end

local function number_figure(fig)
  local n = numbers[fig.identifier]
  if not n then return nil end
  local long = fig.caption.long
  if #long > 0 and (long[1].t == "Plain" or long[1].t == "Para") then
    long[1].content = prepend(label(n), long[1].content)
  end
  fig.caption.long = long
  fig.content = fig.content:walk({
    Image = function(img)
      img.caption = prepend(label(n), img.caption)
      return img
    end,
  })
  return fig
end

local function missing(id)
  return pandoc.Strong({ pandoc.Str("¿" .. id .. "?") })
end

local function resolve_cite(cite)
  for _, c in ipairs(cite.citations) do
    if not is_fig_id(c.id) then return nil end
  end
  local cs = cite.citations
  local first = cs[1]
  local name = first.id:sub(1, 1) == "F" and "Fig." or "fig."
  if #cs == 1 then
    local id = "fig:" .. first.id:sub(5)
    local n = numbers[id]
    if not n then
      return { pandoc.Str(name .. NBSP), missing(id) }
    end
    local content
    if #first.prefix > 0 then
      content = prepend(first.prefix, { pandoc.Space(), pandoc.Str(tostring(n)) })
    elseif first.mode == "SuppressAuthor" then
      content = { pandoc.Str(tostring(n)) }
    else
      content = { pandoc.Str(name .. NBSP .. tostring(n)) }
    end
    content = pandoc.List(content)
    content:extend(first.suffix)
    return pandoc.Link(content, "#" .. id)
  end
  local plural = name == "Fig." and "Figs." or "figs."
  local out = pandoc.List({ pandoc.Str(plural .. NBSP) })
  for i, c in ipairs(cs) do
    local id = "fig:" .. c.id:sub(5)
    local n = numbers[id]
    if i > 1 then out:extend({ pandoc.Str(","), pandoc.Space() }) end
    if n then
      out:insert(pandoc.Link({ pandoc.Str(tostring(n)) }, "#" .. id))
    else
      out:insert(missing(id))
    end
  end
  return out
end

function Pandoc(doc)
  local count = 0
  doc:walk({
    traverse = "topdown",
    Figure = function(fig)
      if fig.identifier:match("^fig:") and not numbers[fig.identifier] then
        count = count + 1
        numbers[fig.identifier] = count
      end
    end,
  })
  doc = doc:walk({ Figure = number_figure })
  doc = doc:walk({ Cite = resolve_cite })
  return doc
end
`;
