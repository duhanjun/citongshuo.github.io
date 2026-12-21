/*
Credits: this script is shamelessly borrowed from
https://github.com/kitian616/jekyll-TeXt-theme
*/
(function() {
  function safeDecode(value) {
    if (value === undefined) return undefined;
    try {
      // url_encode 把空格编码为 '+'，其余按百分号编码
      return decodeURIComponent(value.replace(/\+/g, ' '));
    } catch (e) {
      // 非法百分号序列原样返回，避免 URIError 中断页面
      return value;
    }
  }

  function queryString() {
    var i = 0, queryObj = Object.create(null), pair, key, value;
    var queryStr = window.location.search.substring(1);
    var queryArr = queryStr.split('&');
    for (i = 0; i < queryArr.length; i++) {
      pair = queryArr[i].split('=');
      key = safeDecode(pair[0]);
      if (!key) continue;
      value = pair.length > 1 ? safeDecode(pair.slice(1).join('=')) : undefined;
      // If first entry with this name
      if (typeof queryObj[key] === 'undefined') {
        queryObj[key] = value;
        // If second entry with this name
      } else if (typeof queryObj[key] === 'string') {
        queryObj[key] = [queryObj[key], value];
        // If third or later entry with this name
      } else {
        queryObj[key].push(value);
      }
    }
    return queryObj;
  }

  var setUrlQuery = (function() {
    var baseUrl =  window.location.href.split('?')[0];
    return function(query) {
      if (typeof query === 'string') {
        window.history.replaceState(null, '', baseUrl + query);
      } else {
        window.history.replaceState(null, '', baseUrl);
      }
    };
  })();

  $(document).ready(function() {
    var $tags = $('.js-tags');
    var $articleTags = $tags.find('.tag-button');
    var $tagShowAll = $tags.find('.tag-button--all');
    var $result = $('.js-result');
    var $sections = $result.find('section');
    var sectionArticles = []
    var $lastFocusButton = null;
    var sectionTopArticleIndex = [];
    var hasInit = false;

    $sections.each(function() {
      sectionArticles.push($(this).find('.item'));
    });

    function init() {
      var i, index = 0;
      for (i = 0; i < $sections.length; i++) {
        sectionTopArticleIndex.push(index);
        index += $sections.eq(i).find('.item').length;
      }
      sectionTopArticleIndex.push(index);
    }

    function searchButtonsByTag(_tag/*raw tag*/) {
      if (!_tag) {
        return $tagShowAll;
      }
      // 白名单：遍历已知按钮做精确字符串比对，绝不把 query 拼进 jQuery 选择器
      var _buttons = $articleTags.filter(function () {
        return $(this).attr('data-encode') === _tag;
      });
      if (_buttons.length === 0) {
        return $tagShowAll;
      }
      return _buttons;
    }

    function buttonFocus(target) {
      if (target) {
        target.addClass('focus');
        $lastFocusButton && !$lastFocusButton.is(target) && $lastFocusButton.removeClass('focus');
        $lastFocusButton = target;
      }
    }

    function tagSelect (tag/*raw tag*/, target) {
      var result = {}, $articles;
      var i, j, k, _tag;

      for (i = 0; i < sectionArticles.length; i++) {
        $articles = sectionArticles[i];
        for (j = 0; j < $articles.length; j++) {
          if (tag === '' || tag === undefined) {
            result[i] || (result[i] = {});
            result[i][j] = true;
          } else {
            var tags = $articles.eq(j).data('tags').split(',');
            for (k = 0; k < tags.length; k++) {
              if (tags[k] === tag) {
                result[i] || (result[i] = {});
                result[i][j] = true; break;
              }
            }
          }
        }
      }

      for (i = 0; i < sectionArticles.length; i++) {
        result[i] && $sections.eq(i).removeClass('d-none');
        result[i] || $sections.eq(i).addClass('d-none');
        for (j = 0; j < sectionArticles[i].length; j++) {
          if (result[i] && result[i][j]) {
            sectionArticles[i].eq(j).removeClass('d-none');
          } else {
            sectionArticles[i].eq(j).addClass('d-none');
          }
        }
      }

      hasInit || ($result.removeClass('d-none'), hasInit = true);


      if (target) {
        buttonFocus(target);
        _tag = target.attr('data-encode');
        if (_tag === '' || typeof _tag !== 'string') {
          setUrlQuery();
        } else {
          setUrlQuery('?tag=' + encodeURIComponent(_tag));
        }
      } else {
        buttonFocus(searchButtonsByTag(tag));
      }
    }

    var query = queryString(),
        _tag = query.tag,
        knownEncodedTags = Object.create(null);

    init();
    // 仅接受页面上真实存在的编码标签，非法 ?tag= 值按「全部」处理
    $articleTags.each(function () {
      var enc = $(this).attr('data-encode');
      if (typeof enc === 'string') knownEncodedTags[enc] = true;
    });
    if (typeof _tag !== 'string' || !knownEncodedTags[_tag]) {
      _tag = undefined;
    }
    tagSelect(_tag);

    $tags.on('click', 'a', function() {   /* only change */
      tagSelect($(this).data('encode'), $(this));
    });

  });
})();
