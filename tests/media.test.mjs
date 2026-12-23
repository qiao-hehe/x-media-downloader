import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mediaUtils = require('../src/utils/media.js');

test('upgradeImageUrl: 将各种 pbs.twimg.com 链接升级为 name=orig', () => {
  const r1 = mediaUtils.upgradeImageUrl('https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=small');
  assert.equal(r1.url, 'https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=orig');
  assert.equal(r1.ext, 'jpg');

  const r2 = mediaUtils.upgradeImageUrl('https://pbs.twimg.com/media/XyZ123.png:large');
  assert.equal(r2.url, 'https://pbs.twimg.com/media/XyZ123?format=png&name=orig');
  assert.equal(r2.ext, 'png');

  const r3 = mediaUtils.upgradeImageUrl('https://pbs.twimg.com/media/WebpPic?format=webp&name=medium', 'png');
  assert.equal(r3.url, 'https://pbs.twimg.com/media/WebpPic?format=png&name=orig');
  assert.equal(r3.ext, 'png');
});

test('extractTweetsFromGraphQL: 提取多图、GIF 与最高码率视频', () => {
  const mockGraphQL = {
    data: {
      home: {
        instructions: [
          {
            entries: [
              {
                content: {
                  itemContent: {
                    tweet_results: {
                      result: {
                        __typename: 'TweetWithVisibilityResults',
                        tweet: {
                          rest_id: '1890000000001',
                          core: {
                            user_results: {
                              result: {
                                legacy: {
                                  screen_name: 'hakimi_artist',
                                  name: '哈基米画师'
                                }
                              }
                            }
                          },
                          legacy: {
                            id_str: '1890000000001',
                            extended_entities: {
                              media: [
                                {
                                  id_str: 'm1',
                                  type: 'photo',
                                  media_url_https: 'https://pbs.twimg.com/media/Art01.png',
                                  original_info: { width: 2048, height: 1536 }
                                },
                                {
                                  id_str: 'm2',
                                  type: 'animated_gif',
                                  media_url_https: 'https://pbs.twimg.com/tweet_video_thumb/Gif01.jpg',
                                  video_info: {
                                    variants: [
                                      {
                                        bitrate: 0,
                                        content_type: 'video/mp4',
                                        url: 'https://video.twimg.com/tweet_video/Gif01.mp4'
                                      }
                                    ]
                                  }
                                },
                                {
                                  id_str: 'm3',
                                  type: 'video',
                                  media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/Vid01.jpg',
                                  video_info: {
                                    variants: [
                                      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/pl.m3u8' },
                                      { bitrate: 432000, content_type: 'video/mp4', url: 'https://video.twimg.com/low.mp4' },
                                      { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/high.mp4' }
                                    ]
                                  }
                                }
                              ]
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            ]
          }
        ]
      }
    }
  };

  const tweets = mediaUtils.extractTweetsFromGraphQL(mockGraphQL);
  assert.equal(tweets.length, 1);
  assert.equal(tweets[0].tweetId, '1890000000001');
  assert.equal(tweets[0].authorHandle, 'hakimi_artist');
  assert.equal(tweets[0].media.length, 3);

  assert.equal(tweets[0].media[0].type, 'photo');
  assert.equal(tweets[0].media[0].url, 'https://pbs.twimg.com/media/Art01?format=png&name=orig');

  assert.equal(tweets[0].media[1].type, 'animated_gif');
  assert.equal(tweets[0].media[1].url, 'https://video.twimg.com/tweet_video/Gif01.mp4');

  assert.equal(tweets[0].media[2].type, 'video');
  assert.equal(tweets[0].media[2].url, 'https://video.twimg.com/high.mp4');
  assert.equal(tweets[0].media[2].bitrate, 2176000);
});

test('buildDownloadFilename: 正确清洗路径并支持按画师分文件夹与 GIF 标记', () => {
  const path1 = mediaUtils.buildDownloadFilename(
    {
      authorHandle: 'bad:name/artist*',
      tweetId: '123456',
      index: 2,
      ext: 'gif',
      mediaType: 'animated_gif'
    },
    { rootFolder: 'X-Media', groupByAuthor: true }
  );
  assert.equal(path1, 'X-Media/bad_name_artist_/bad_name_artist__123456_02_gif.gif');

  const path2 = mediaUtils.buildDownloadFilename(
    {
      authorHandle: 'qiao_hehe',
      tweetId: '999999',
      index: 1,
      ext: 'jpg',
      mediaType: 'photo'
    },
    { rootFolder: 'MyX', groupByAuthor: false }
  );
  assert.equal(path2, 'MyX/qiao_hehe_999999_01.jpg');
});
